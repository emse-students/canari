import { answerText, commentText, otherText } from '$lib/forms/answerText';
import type { Selections } from '$lib/forms/fillAnswers';
import { questionItemsOf } from '$lib/forms/formBlocks';
import { isAttachmentRef, type AttachmentRef } from './attachments';
import type { SchemeDocument } from './document';

/** One answered question of a report, ready to draw. */
export interface AnsweredLine {
  id: string;
  label: string;
  /** The file this answer names, when it is a file answer this build can read. */
  file: AttachmentRef | null;
  text: string;
  comment: string;
}

/**
 * The answered questions of a report under the questions of its day, in order. A file answer this build
 * cannot read says nothing rather than a staged id or a key. Shared by the screen and the PDF export so
 * the two can never disagree on what a report says.
 */
export function answeredLines(document: SchemeDocument, answers: Selections): AnsweredLine[] {
  return questionItemsOf(document.questions)
    .map((item) => {
      const answer = answers[item.id];
      const file = item.type === 'file' && isAttachmentRef(answer) ? answer : null;
      return {
        id: item.id,
        label: item.label,
        file,
        text:
          item.type === 'file'
            ? ''
            : answerText(answer, item, undefined, null, otherText(answers, item.id)),
        comment: commentText(answers, item.id),
      };
    })
    .filter(({ text, comment, file }) => text || comment || file);
}
