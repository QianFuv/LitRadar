package scholarly

import (
	"context"
	"errors"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"time"

	"github.com/QianFuv/LitRadar/apps/server/internal/transport"
)

const (
	// crossrefMinimumTimeoutSeconds keeps slow Crossref list responses from being abandoned while they still hold a concurrency slot.
	crossrefMinimumTimeoutSeconds = 60
	// crossrefRetryableStatusAttempts bounds 429 and 5xx attempts; the logical request budget still caps total waiting.
	crossrefRetryableStatusAttempts = 6
)

// crossrefTimeoutSeconds raises the configured per-attempt timeout to the Crossref minimum.
func (live *LiveTransport) crossrefTimeoutSeconds() uint64 {
	return max(live.config.TimeoutSeconds, crossrefMinimumTimeoutSeconds)
}

// crossrefRetryDelay returns a jittered exponential backoff of 2^attempt seconds, never shorter than half of it.
func crossrefRetryDelay(number int) scheduleTime {
	ceiling := uint64(2000) << uint(min(max(number, 1), 5)-1)
	return milliseconds(ceiling/2 + rand.Uint64N(ceiling/2+1))
}

func crossrefAttemptLimit(timeout uint64) int {
	selected := 3
	for attempts := 4; attempts <= 6; attempts++ {
		envelope := saturatingMultiply(max(timeout, 1), uint64(attempts))
		for index := 1; index < attempts; index++ {
			envelope = saturatingAdd(envelope, 1<<uint(index-1))
		}
		if envelope > 180 {
			break
		}
		selected = attempts
	}
	return selected
}
func (live *LiveTransport) executeCrossref(ctx context.Context, url string, query []QueryPair) (any, error) {
	const endpoint = "journal_works"
	deadline := live.logicalDeadline(ctx)
	transportMaximum := crossrefAttemptLimit(live.crossrefTimeoutSeconds())
	maximum := max(transportMaximum, crossrefRetryableStatusAttempts)
	for number := 1; number <= maximum; number++ {
		if !live.crossref.wait(ctx, deadline) {
			return nil, sourceDeadlineError(Crossref)
		}
		if _, hasTime := transport.Remaining(deadline); !hasTime || ctx.Err() != nil {
			return nil, sourceDeadlineError(Crossref)
		}
		payload, shouldRetry, err := live.crossrefAttempt(ctx, deadline, url, query, number, transportMaximum)
		if !shouldRetry {
			return payload, err
		}
	}
	return nil, &Error{Kind: "Request", Service: Crossref, Endpoint: endpoint, Message: "request retry loop exhausted"}
}
func (live *LiveTransport) recordCrossref(ctx context.Context, record executionAttempt) {
	if !record.attempt.DidSucceed {
		status := uint16(0)
		if record.attempt.StatusCode != nil {
			status = *record.attempt.StatusCode
		}
		slog.WarnContext(ctx, "source request failed", "event", "source.request.failed", "component", "source", "provider", Crossref, "endpoint", record.attempt.Endpoint, "method", record.attempt.Method, "attempt", record.Number, "outcome", "failure", "error_kind", record.ErrorKind, "http_status", status, "has_http_status", record.attempt.StatusCode != nil, "is_retry", record.attempt.DidRetry, "will_retry", record.WillRetry, "duration_ms", record.DurationMillis)
	}
	live.attempts = append(live.attempts, record.attempt)
}

// crossrefAttempt owns request cancellation and publishes header cooldown before reading one response body.
func (live *LiveTransport) crossrefAttempt(ctx context.Context, deadline time.Time, url string, query []QueryPair, number, maximum int) (any, bool, error) {
	const endpoint = "journal_works"
	request, cancel, err := live.buildRequest(ctx, deadline, live.crossrefTimeoutSeconds(), "GET", url, query, nil, nil)
	if err != nil {
		return nil, false, &Error{Kind: "Request", Service: Crossref, Endpoint: endpoint, Message: "request build failed"}
	}
	started := time.Now()
	response, err := live.client.Transport.RoundTrip(request)
	if err != nil {
		cancel()
		return live.crossrefTransportFailure(ctx, deadline, url, number, maximum, started)
	}
	status := uint16(response.StatusCode)
	delay, isRetryable := live.observeCrossrefResponseHeaders(status, response.Header, number)
	payload, bodyError := responseJSON(response)
	cancel()
	payload, isTooLarge, err := live.normalizeCrossrefResponse(ctx, request.URL.String(), number, status, started, payload, bodyError)
	if err != nil {
		return nil, false, err
	}
	if status < 200 || status >= 300 {
		return live.crossrefHTTPFailure(ctx, deadline, request.URL.String(), number, status, started, payload, isRetryable, isTooLarge, delay)
	}
	live.recordCrossref(ctx, newAttempt(Crossref, endpoint, "GET", request.URL.String(), number, 0, &status, true, false, "none", started))
	return payload, false, nil
}

// crossrefTransportFailure retains the calculated transport retry ceiling and safe attempt logging.
func (live *LiveTransport) crossrefTransportFailure(ctx context.Context, deadline time.Time, url string, number, maximum int, started time.Time) (any, bool, error) {
	const endpoint = "journal_works"
	delay := seconds(1 << uint(number-1))
	shouldRetry := number < maximum && transport.CanWait(delay.timer(), deadline)
	record := newAttempt(Crossref, endpoint, "GET", url, number, 0, nil, false, shouldRetry, "transport", started)
	message := "transport failure"
	record.attempt.Error = &message
	live.recordCrossref(ctx, record)
	if shouldRetry {
		if !transport.RetrySleep(ctx, delay.timer(), deadline) {
			return nil, false, sourceDeadlineError(Crossref)
		}
		return nil, true, nil
	}
	return nil, false, &Error{Kind: "Request", Service: Crossref, Endpoint: endpoint, Message: message}
}

// observeCrossrefResponseHeaders publishes supplied throttle before body reads and derives HTTP retry delay.
func (live *LiveTransport) observeCrossrefResponseHeaders(status uint16, headers http.Header, number int) (scheduleTime, bool) {
	retry := retryHeader(headers)
	outcome := httpHealth(status)
	isRetryable := outcome == healthRateLimited || outcome == healthTransient
	if isRetryable && retry != nil {
		live.crossref.deferFor(*retry)
	}
	delay := crossrefRetryDelay(number)
	if retry != nil {
		delay = later(delay, *retry)
	}
	return delay, isRetryable
}

// normalizeCrossrefResponse retains invalid-JSON payloads and terminal non-rate-limit body errors.
func (live *LiveTransport) normalizeCrossrefResponse(ctx context.Context, address string, number int, status uint16, started time.Time, payload any, bodyError error) (any, bool, error) {
	const endpoint = "journal_works"
	isTooLarge := false
	if errors.Is(bodyError, transport.ErrInvalidJSON) {
		payload = map[string]any{"error": transport.ErrInvalidJSON.Error()}
		bodyError = nil
	}
	if bodyError != nil {
		if status == 429 {
			isTooLarge = errors.Is(bodyError, transport.ErrTooLarge)
			payload = map[string]any{"error": "source rate limited"}
		} else {
			errorKind := "response_body"
			if errors.Is(bodyError, transport.ErrTooLarge) {
				errorKind = "response_too_large"
			}
			record := newAttempt(Crossref, endpoint, "GET", address, number, 0, &status, false, false, errorKind, started)
			message := bodyError.Error()
			record.attempt.Error = &message
			live.recordCrossref(ctx, record)
			return nil, false, &Error{Kind: "Request", Service: Crossref, Endpoint: endpoint, Message: message}
		}
	}
	return payload, isTooLarge, nil
}

// crossrefHTTPFailure bounds retryable statuses by their own attempt ceiling and publishes terminal cooldown.
func (live *LiveTransport) crossrefHTTPFailure(ctx context.Context, deadline time.Time, address string, number int, status uint16, started time.Time, payload any, isRetryable, isTooLarge bool, delay scheduleTime) (any, bool, error) {
	const endpoint = "journal_works"
	shouldRetry := isRetryable && number < crossrefRetryableStatusAttempts && !isTooLarge && transport.CanWait(delay.timer(), deadline)
	record := newAttempt(Crossref, endpoint, "GET", address, number, 0, &status, false, shouldRetry, "http_status", started)
	record.attempt.Error = optionalString(field(payload, "error"))
	live.recordCrossref(ctx, record)
	if shouldRetry {
		if !transport.RetrySleep(ctx, delay.timer(), deadline) {
			return nil, false, sourceDeadlineError(Crossref)
		}
		return nil, true, nil
	}
	if isRetryable {
		live.crossref.deferFor(delay)
	}
	return nil, false, &Error{Kind: "HttpStatus", Service: Crossref, Endpoint: endpoint, StatusCode: status, Body: payload}
}
