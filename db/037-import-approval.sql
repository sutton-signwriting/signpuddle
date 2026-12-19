-- Previously queued applications have no matching approval and pause for review.
ALTER TABLE jobs ADD COLUMN approval_marker text;
