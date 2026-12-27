import { Logger } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { AssociationsController } from './associations.controller';
import type { AssociationsService } from './associations.service';
import type { ProductsService } from './products.service';
import type { PartnershipsService } from './partnerships.service';
import type { FollowsService } from '../follows/follows.service';
import type { UserTagService } from '../users/user-tag.service';
import type { UserProfileService } from './user-profile.service';
import { testGridService } from '../grid/grid.fixture';

/**
 * `GET associations/slug/:slug/page` answers the association, its roster, shop, partnership cards
 * and the caller's follow state in ONE read, so the page no longer pays a round trip between the
 * slug read and the four reads keyed by the id it returns.
 */
describe('AssociationsController.pageBySlug', () => {
  const row = { id: 'a1', slug: 'bde', name: 'BDE', type: 'association' };

  function make(
    over: {
      products?: () => Promise<unknown[]>;
      partnerships?: () => Promise<unknown[]>;
      follows?: boolean | Error;
    } = {}
  ) {
    const service = {
      withPaymentsReady: jest.fn((rows: unknown[]) => Promise.resolve(rows)),
      findBySlug: jest.fn(() => Promise.resolve(row)),
      assertReviewerMayReadRoster: jest.fn(() => Promise.resolve()),
      mayAct: jest.fn(() => Promise.resolve(false)),
      listMembers: jest.fn(() => Promise.resolve([{ userId: 'u2', role: 'Member' }])),
    };
    const products = {
      listByAssoc: jest.fn(over.products ?? (() => Promise.resolve([{ id: 'p1' }]))),
    };
    const partnerships = {
      listActiveByAssoc: jest.fn(over.partnerships ?? (() => Promise.resolve([{ id: 'c1' }]))),
    };
    const follows = {
      isFollowing: jest.fn(() =>
        over.follows instanceof Error
          ? Promise.reject(over.follows)
          : Promise.resolve(over.follows ?? true)
      ),
    };
    const controller = new AssociationsController(
      service as unknown as AssociationsService,
      products as unknown as ProductsService,
      partnerships as unknown as PartnershipsService,
      follows as unknown as FollowsService,
      {} as UserTagService,
      {} as UserProfileService,
      {} as never,
      testGridService()
    );
    return { controller, service, products, partnerships, follows };
  }

  it('answers the five parts from the id the slug resolved, in one call', async () => {
    const { controller, service, products, partnerships, follows } = make();
    const page = await controller.pageBySlug('bde', 'u1');
    expect(service.findBySlug).toHaveBeenCalledWith('bde');
    expect(page.association.id).toBe('a1');
    expect(page.members).toEqual([{ userId: 'u2', role: 'Member' }]);
    expect(page.products).toEqual([{ id: 'p1' }]);
    expect(page.partnerships).toEqual([{ id: 'c1' }]);
    expect(page.following).toBe(true);
    expect(products.listByAssoc).toHaveBeenCalledWith('a1', 'u1');
    expect(partnerships.listActiveByAssoc).toHaveBeenCalledWith('a1', 'u1');
    expect(follows.isFollowing).toHaveBeenCalledWith('u1', 'a1');
  });

  it('keeps the roster rules of its own route: the reviewer check runs for the caller', async () => {
    const { controller, service } = make();
    await controller.pageBySlug('bde', 'u1');
    expect(service.assertReviewerMayReadRoster).toHaveBeenCalledWith('u1', 'a1');
    expect(service.listMembers).toHaveBeenCalledWith('a1', {
      includePermissions: false,
      callerId: 'u1',
    });
  });

  it('answers an empty shop, not a failed page, when the shop read throws', async () => {
    const { controller } = make({ products: () => Promise.reject(new Error('shop down')) });
    const page = await controller.pageBySlug('bde', 'u1');
    expect(page.products).toEqual([]);
    expect(page.members).toHaveLength(1);
  });

  it('answers no partnership cards, not a failed page, when that read throws', async () => {
    const { controller } = make({ partnerships: () => Promise.reject(new Error('cards down')) });
    const page = await controller.pageBySlug('bde', 'u1');
    expect(page.partnerships).toEqual([]);
    expect(page.products).toEqual([{ id: 'p1' }]);
  });

  it('answers following=false, not a failed page, when the follow read throws, logged at error', async () => {
    const { controller } = make({ follows: new Error('follows down') });
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const page = await controller.pageBySlug('bde', 'u1');
    expect(page.following).toBe(false);
    expect(page.members).toHaveLength(1);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('follow status'),
      expect.any(String)
    );
    error.mockRestore();
  });

  it('does not ask the follow table for a caller with no session', async () => {
    const { controller, follows } = make();
    const page = await controller.pageBySlug('bde', '');
    expect(page.following).toBe(false);
    expect(follows.isFollowing).not.toHaveBeenCalled();
  });

  it('is behind NginxAuthGuard, like every other read of the association', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      AssociationsController.prototype['pageBySlug']
    ) as unknown[] | undefined;
    expect(guards).toContain(NginxAuthGuard);
  });
});
