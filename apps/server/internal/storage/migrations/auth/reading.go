package auth

const versionTwentyFourSQL = `
CREATE TABLE reading_states (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    db_name TEXT NOT NULL,
    article_id INTEGER NOT NULL CHECK (article_id > 0),
    is_read INTEGER NOT NULL CHECK (is_read IN (0, 1)),
    saved_at REAL NOT NULL CHECK (saved_at >= 0),
    PRIMARY KEY (user_id, db_name, article_id),
    CHECK (is_read = 1 OR saved_at > 0)
);
CREATE INDEX idx_reading_basket ON reading_states(user_id, saved_at DESC, db_name, article_id)
    WHERE saved_at > 0;
`
