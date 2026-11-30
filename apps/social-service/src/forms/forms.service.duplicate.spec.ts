/// <reference types="jest" />
import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { FormsService } from './forms.service';
import { questionImageUrl } from './form-item-images.service';
import { FORM_DUPLICATE_IMAGE_COPY_FAILED } from './form-duplicate';

/** "Dupliquer": the copy is a DRAFT create of the same questions under new ids, with nothing else. */
describe('FormsService - duplicate a form', () => {
  const IMG = '55555555-5555-4555-8555-555555555555';
  const COPY = '66666666-6666-4666-8666-666666666666';
  const sourceItems = [
    {
      id: 'q1',
      label: 'Menu',
      type: 'short_text',
      required: true,
      imageUrl: questionImageUrl(IMG),
    },
    {
      id: 'q2',
      label: 'Table',
      type: 'short_text',
      required: false,
      dependsOn: 'q1',
      dependsValue: 'x',
    },
  ];

  function makeService(stored: Record<string, unknown> = {}) {
    const form: any = {
      id: 'f-source',
      ownerId: 'alice',
      title: 'Gala 2025',
      associationId: null,
      anonymous: false,
      isPublic: false,
      status: 'published',
      basePrice: 1200,
      requiresPayment: false,
      paymentMethods: ['card'],
      opensAt: new Date('2025-01-01'),
      closedAt: new Date('2025-02-01'),
      items: sourceItems,
      ...stored,
    };
    const tx = {
      save: jest.fn((_e: unknown, row: any) => Promise.resolve({ id: 'f-copy', ...row })),
    };
    const formRepo: any = {
      findOne: jest.fn(() => Promise.resolve(form)),
      create: jest.fn((row: any) => row),
      save: jest.fn((row: any) => Promise.resolve({ id: 'f-copy', ...row })),
      manager: {
        // No unpublished revision for the source.
        query: jest.fn(() => Promise.resolve([])),
        transaction: jest.fn((fn: (m: unknown) => unknown) => fn(tx)),
      },
    };
    const submissionRepo: any = { find: jest.fn(), save: jest.fn(), insert: jest.fn() };
    const images = {
      fetchPublic: jest.fn(() =>
        Promise.resolve({ buffer: Buffer.from('x'), mimetype: 'image/png' })
      ),
      record: jest.fn(() => Promise.resolve()),
      deleteUnrecorded: jest.fn(() => Promise.resolve()),
      releaseUncited: jest.fn(() => Promise.resolve()),
      claimForSave: jest.fn(() => Promise.resolve([COPY])),
      bindToForm: jest.fn(() => Promise.resolve()),
    };
    const associations = { uploadPublicImage: jest.fn(() => Promise.resolve(COPY)) };
    const service = new FormsService(
      formRepo,
      submissionRepo,
      {} as any,
      {} as any,
      associations as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { enabled: () => false } as any,
      images as any
    );
    for (const name of [
      'assertKindMayPrice',
      'assertRespondentsCanPay',
      'assertCotisationConfigValid',
    ]) {
      jest.spyOn(service as any, name).mockResolvedValue(undefined);
    }
    return { service, formRepo, submissionRepo, images, associations };
  }

  const dto = { title: 'Gala 2025 (copie)' };

  it('copies the questions and prices under new ids, as a draft with no date', async () => {
    const { service, formRepo } = makeService();
    const out = await service.duplicate('f-source', dto, 'alice', false, 'Bearer t');
    expect(out).toEqual({ id: 'f-copy' });
    const row = formRepo.create.mock.calls[0][0];
    expect(row).toMatchObject({
      title: 'Gala 2025 (copie)',
      ownerId: 'alice',
      status: 'draft',
      basePrice: 1200,
      opensAt: null,
      closedAt: null,
    });
    expect(row.items.map((i: any) => i.label)).toEqual(['Menu', 'Table']);
    const ids = row.items.map((i: any) => i.id);
    expect(ids).not.toContain('q1');
    expect(ids).not.toContain('q2');
    // The copy's answer condition follows its source's NEW id.
    expect(row.items[1].dependsOn).toBe(ids[0]);
  });

  it('refuses whoever may not edit the original, before reading or writing anything', async () => {
    const { service, formRepo, images } = makeService();
    await expect(
      service.duplicate('f-source', dto, 'bob', false, 'Bearer t')
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(formRepo.create).not.toHaveBeenCalled();
    expect(images.fetchPublic).not.toHaveBeenCalled();
  });

  it('carries no answer, payment or seat: the submissions are never read or written', async () => {
    const { service, submissionRepo, formRepo } = makeService({
      requiresPayment: true,
      maxSubmissions: 10,
    });
    await service.duplicate('f-source', dto, 'alice', false, 'Bearer t');
    expect(submissionRepo.find).not.toHaveBeenCalled();
    expect(submissionRepo.save).not.toHaveBeenCalled();
    expect(submissionRepo.insert).not.toHaveBeenCalled();
    const row = formRepo.create.mock.calls[0][0];
    expect(row.status).toBe('draft');
    expect(row.maxSubmissions).toBe(10);
  });

  it('copies a question image to an asset of its own and cites the copy', async () => {
    const { service, formRepo, images, associations } = makeService();
    await service.duplicate('f-source', dto, 'alice', false, 'Bearer t');
    expect(images.fetchPublic).toHaveBeenCalledWith(IMG);
    expect(associations.uploadPublicImage).toHaveBeenCalledWith(
      expect.anything(),
      'Bearer t',
      'content'
    );
    expect(images.record).toHaveBeenCalledWith(COPY, null, 'alice');
    expect(formRepo.create.mock.calls[0][0].items[0].imageUrl).toBe(questionImageUrl(COPY));
  });

  it('refuses the whole duplicate when an image cannot be copied, creating nothing', async () => {
    const { service, formRepo, images } = makeService();
    images.fetchPublic.mockRejectedValueOnce(new Error('media down'));
    const run = service.duplicate('f-source', dto, 'alice', false, 'Bearer t');
    await expect(run).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(run).rejects.toMatchObject({
      response: { code: FORM_DUPLICATE_IMAGE_COPY_FAILED },
    });
    expect(formRepo.create).not.toHaveBeenCalled();
  });

  it('answers a repeated duplicate with the copy it already made, copying no image again', async () => {
    const { service, formRepo, images } = makeService();
    const key = '77777777-7777-4777-8777-777777777777';
    formRepo.findOne
      .mockResolvedValueOnce({
        id: 'f-source',
        ownerId: 'alice',
        associationId: null,
        items: sourceItems,
      })
      .mockResolvedValueOnce({
        id: 'f-already',
        ownerId: 'alice',
        associationId: null,
        deletedAt: null,
      });
    const out = await service.duplicate(
      'f-source',
      { ...dto, clientCreateId: key },
      'alice',
      false,
      'Bearer t'
    );
    expect(out).toEqual({ id: 'f-already' });
    expect(images.fetchPublic).not.toHaveBeenCalled();
    expect(formRepo.create).not.toHaveBeenCalled();
  });
});
