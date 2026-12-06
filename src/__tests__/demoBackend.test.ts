import { describe, expect, it } from 'vitest';
import { handleStaticDemoRequest } from '../demoBackend';
import type {
  BlindBoxOpenResult,
  CheckoutQuote,
  HomeShowcaseResponse,
  Order,
  SavingsSummary,
  UserProfile,
} from '../types';
import type { MarketplaceFeedResponse, ShopMenuResponse } from '../api';

describe('Static GitHub Pages demo backend', () => {
  it('supports zero-config auth, home showcase, marketplace, chat, blind-box, quote and simulated checkout', async () => {
    const user = await handleStaticDemoRequest<UserProfile>('/api/auth/me');
    expect(user.id).toBeTruthy();

    const showcase = await handleStaticDemoRequest<HomeShowcaseResponse>('/api/home/showcase?limit=6&mode=value');
    expect(showcase.cards.length).toBeGreaterThanOrEqual(4);
    expect(showcase.couponBanner?.expiringSoon?.amount).toBe(16);

    const feed = await handleStaticDemoRequest<MarketplaceFeedResponse>('/api/marketplace/feed?sort=cheapest');
    expect(feed.shops.length).toBeGreaterThanOrEqual(8);

    const menu = await handleStaticDemoRequest<ShopMenuResponse>(
      `/api/meituan/shop/${encodeURIComponent(feed.shops[0].restaurant.id)}/menu`,
    );
    expect(menu.items.length).toBeGreaterThanOrEqual(3);

    const box = await handleStaticDemoRequest<BlindBoxOpenResult>('/api/blind-box', {
      method: 'POST',
      body: JSON.stringify({ budget: { min: 0, max: 20 } }),
    });
    expect(box.recommendation.restaurant.name).toBeTruthy();
    expect(box.alternatives.length).toBeGreaterThanOrEqual(1);

    const quote = await handleStaticDemoRequest<CheckoutQuote>('/api/orders/quote', {
      method: 'POST',
      body: JSON.stringify({
        useCoupon: true,
        items: [
          {
            id: 'c1',
            restaurant: menu.restaurant,
            menuItem: menu.items[0],
            quantity: 2,
          },
        ],
      }),
    });
    expect(quote.currentSubtotal).toBeGreaterThan(0);

    const created = await handleStaticDemoRequest<Order>('/api/orders', {
      method: 'POST',
      body: JSON.stringify({
        useCoupon: true,
        address: '示范商圈 · 美食广场',
        items: [{ id: 'c1', restaurant: menu.restaurant, menuItem: menu.items[0], quantity: 2 }],
      }),
    });
    const paid = await handleStaticDemoRequest<Order>(`/api/orders/${created.id}`, {
      method: 'POST',
      body: JSON.stringify({ action: 'pay' }),
    });
    expect(paid.status).toBe('paid');

    const summary = await handleStaticDemoRequest<SavingsSummary>('/api/user/savings-summary');
    expect(summary.totalSaved).toBeGreaterThan(0);
  });
});
