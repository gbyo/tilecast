-- +goose Up
ALTER TABLE screen_player_status DROP CONSTRAINT screen_player_status_player_family_check;
ALTER TABLE screen_player_status ADD CONSTRAINT screen_player_status_player_family_check
    CHECK (player_family ~ '^[a-z][a-z0-9-]{0,31}$');

-- +goose Down
UPDATE screen_player_status SET player_family=NULL
    WHERE player_family NOT IN ('android', 'electron-linux', 'edge', 'windows', 'browser');
ALTER TABLE screen_player_status DROP CONSTRAINT screen_player_status_player_family_check;
ALTER TABLE screen_player_status ADD CONSTRAINT screen_player_status_player_family_check
    CHECK (player_family IN ('android', 'electron-linux', 'edge', 'windows', 'browser'));
