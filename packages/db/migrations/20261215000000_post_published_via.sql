-- migrate:up
ALTER TABLE post ADD COLUMN published_via text CHECK (published_via IN ('api', 'buffer'));

-- Existing published rows take the channel's current publish_via. This can be wrong for a post published
-- before the channel switched between direct and Buffer; new rows are written by the publish job.
UPDATE post
SET published_via = channel.publish_via
FROM channel
WHERE channel.id = post.channel_id AND post.status = 'published';

-- migrate:down
ALTER TABLE post DROP COLUMN published_via;
