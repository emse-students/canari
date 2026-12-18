import { Marked } from 'marked';
import { extractMentionUserIds } from '$lib/utils/mentions';
import { preprocessPostMarkdown } from '$lib/utils/posts/postMarkdown';

const marked = new Marked({ gfm: true, breaks: true });
const QUIET_LINK = /^(https?:\/\/|mailto:|tel:|#hashtag-)/i;

/**
 * Whether a Markdown text LOADS NOTHING when drawn. A picture is fetched from wherever it points, so one
 * slipped in by a single referent would hand them the address of everybody who opens the form; a
 * mention asks this estate for a profile, under the reader's own account. Read with the renderer's own
 * parser (`ProfileBioMarkdown`), because a list of forbidden spellings always misses one.
 */
export function isQuietProse(text: string): boolean {
  if (extractMentionUserIds(text).length > 0) return false;
  let quiet = true;
  marked.walkTokens(marked.lexer(preprocessPostMarkdown(text)), (token) => {
    if (token.type === 'image' || token.type === 'html') quiet = false;
    if (token.type === 'link' && !QUIET_LINK.test(String(token.href))) quiet = false;
  });
  return quiet;
}
