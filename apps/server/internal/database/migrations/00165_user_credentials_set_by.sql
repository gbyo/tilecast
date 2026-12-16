-- +goose Up

-- The account that last set a user's password. Whoever set it can sign in as
-- that user, so an access change that would give the user more than that
-- account could grant waits until someone else sets a new password. NULL is a
-- password set before this column existed, at setup, or by host recovery.
-- There is no foreign key: deleting the account that set the password does not
-- make the password unknown to that person.
ALTER TABLE users
    ADD COLUMN credentials_set_by UUID;

-- +goose Down

ALTER TABLE users
    DROP COLUMN credentials_set_by;
