-- The key in the link that can change a group. NULL while that's still the group's id, as it is for every group at first.
ALTER TABLE groups ADD COLUMN edit_key TEXT;
-- The key in the link that can only look. Made the first time someone who can edit opens the group.
ALTER TABLE groups ADD COLUMN view_key TEXT;
CREATE UNIQUE INDEX groups_by_edit_key ON groups (edit_key);
CREATE UNIQUE INDEX groups_by_view_key ON groups (view_key);
