package auth

const versionTwentyFiveSQL = `
CREATE INDEX idx_delivery_subscriber_recent
    ON delivery_run_items(user_id, finished_at DESC, id DESC)
    WHERE item_kind='subscriber' AND status IN ('succeeded','unknown') AND result_json IS NOT NULL;
`
