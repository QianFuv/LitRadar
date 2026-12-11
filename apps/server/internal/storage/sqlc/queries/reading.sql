-- name: ReadingBasket :many
SELECT db_name, article_id, is_read FROM reading_states
WHERE user_id = ? AND saved_at > 0
ORDER BY saved_at DESC, db_name, article_id;

-- name: ReadingFlags :one
SELECT is_read, saved_at FROM reading_states
WHERE user_id = ? AND db_name = ? AND article_id = ?;

-- name: SaveReadingFlags :exec
INSERT INTO reading_states(user_id, db_name, article_id, is_read, saved_at)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT(user_id, db_name, article_id)
DO UPDATE SET is_read = excluded.is_read, saved_at = excluded.saved_at;

-- name: ClearReadingFlags :exec
DELETE FROM reading_states WHERE user_id = ? AND db_name = ? AND article_id = ?;
