import { m } from '$lib/paraglide/messages';

/** What {@link forwardedCaption} needs to say who forwarded a message. */
export interface ForwardedCaptionInput {
  /** True when the sender's name is already drawn above the bubble (a group's first bubble). */
  headerShown: boolean;
  /** True when the forward is the reader's own message. */
  isOwn: boolean;
  /** Given name of the forwarder (read only when not own and no header names them). */
  senderName: string;
}

/**
 * THE ONE LINE ABOVE A FORWARDED MESSAGE, worded like the reply caption beside it (`replyCaption`):
 * own messages say "you forwarded", a group's header already names the sender so the line drops the
 * name, and anywhere else (1:1, a run's later bubbles) it names them. Messenger words it the same way.
 */
export function forwardedCaption(i: ForwardedCaptionInput): string {
  if (i.isOwn) return m.msg_forwarded_caption_you();
  if (i.headerShown || i.senderName.trim() === '') return m.msg_forwarded_caption_shown();
  return m.msg_forwarded_caption_other({ name: i.senderName });
}
