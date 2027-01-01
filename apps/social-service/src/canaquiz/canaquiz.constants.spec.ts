import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as c from './canaquiz.constants';

describe('canaquiz constants', () => {
  it('equal libs/contracts/canaquiz-limits.json, the editor reads the same file', () => {
    const contract = JSON.parse(
      readFileSync(
        join(__dirname, '..', '..', '..', '..', 'libs', 'contracts', 'canaquiz-limits.json'),
        'utf8'
      )
    );
    expect(c.CANAQUIZ_MAX_QUESTIONS).toBe(contract.maxQuestions);
    expect(c.CANAQUIZ_MAX_TITLE_LENGTH).toBe(contract.maxTitleLength);
    expect(c.CANAQUIZ_MAX_DESCRIPTION_LENGTH).toBe(contract.maxDescriptionLength);
    expect(c.CANAQUIZ_MAX_PROMPT_LENGTH).toBe(contract.maxPromptLength);
    expect(c.CANAQUIZ_MAX_ANSWER_TEXT_LENGTH).toBe(contract.maxAnswerTextLength);
    expect(c.CANAQUIZ_MIN_CHOICES).toBe(contract.minChoices);
    expect(c.CANAQUIZ_MAX_CHOICES).toBe(contract.maxChoices);
    expect(c.CANAQUIZ_MAX_ACCEPTED_ANSWERS).toBe(contract.maxAcceptedAnswers);
    expect(c.CANAQUIZ_MIN_ORDER_ITEMS).toBe(contract.minOrderItems);
    expect(c.CANAQUIZ_MAX_ORDER_ITEMS).toBe(contract.maxOrderItems);
    expect(c.CANAQUIZ_MAX_SLIDER_SPAN).toBe(contract.maxSliderSpan);
    expect(c.CANAQUIZ_MAX_TYPED_ANSWER_LENGTH).toBe(contract.maxTypedAnswerLength);
    expect(c.CANAQUIZ_MAX_OPEN_ANSWER_LENGTH).toBe(contract.maxOpenAnswerLength);
    expect(c.CANAQUIZ_MAX_SCALE_LABEL_LENGTH).toBe(contract.maxScaleLabelLength);
    expect(c.CANAQUIZ_MAX_SCALE_TOP).toBe(contract.maxScaleTop);
    expect(c.CANAQUIZ_MIN_SCALE_SPAN).toBe(contract.minScaleSpan);
    expect(c.CANAQUIZ_MAX_SLIDE_BODY_LENGTH).toBe(contract.maxSlideBodyLength);
    expect(c.CANAQUIZ_MIN_TIME_LIMIT_SEC).toBe(contract.minTimeLimitSec);
    expect(c.CANAQUIZ_MAX_IMAGE_ALT_LENGTH).toBe(contract.maxImageAltLength);
    expect(c.CANAQUIZ_MAX_TIME_LIMIT_SEC).toBe(contract.maxTimeLimitSec);
    expect(c.CANAQUIZ_DEFAULT_TIME_LIMIT_SEC).toBe(contract.defaultTimeLimitSec);
    expect([...c.CANAQUIZ_POINTS_STEPS]).toEqual(contract.pointsSteps);
    expect([...c.CANAQUIZ_SCORED_KINDS]).toEqual(contract.scoredKinds);
    expect([...c.CANAQUIZ_UNSCORED_KINDS]).toEqual(contract.unscoredKinds);
    expect([...c.CANAQUIZ_REASONS]).toEqual(contract.reasons);
    expect(c.CANAQUIZ_INVALID).toBe(contract.codes.invalid);
    expect(c.CANAQUIZ_ASSOCIATION_NOT_YOURS).toBe(contract.codes.associationNotYours);
    expect(c.CANAQUIZ_REWRITE_OWNER_ONLY).toBe(contract.codes.rewriteOwnerOnly);
    expect(c.CANAQUIZ_REVISION_CONFLICT).toBe(contract.codes.revisionConflict);
    expect(c.CANAQUIZ_IMAGE_NOT_YOURS).toBe(contract.codes.imageNotYours);
  });
});
