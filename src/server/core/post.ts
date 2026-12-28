import { reddit } from '@devvit/web/server';
import { dayKey, prettyDay } from '../../shared/puzzle';

/**
 * One post per sheet. The date is in the title so a subreddit builds up a
 * readable archive rather than a wall of identically named posts.
 */
export const createPost = async () => {
  return await reddit.submitCustomPost({
    title: `Airtight — ${prettyDay(dayKey(new Date()))}`,
  });
};
