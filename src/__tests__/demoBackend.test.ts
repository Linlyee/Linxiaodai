import { describe, expect, it } from 'vitest';
import { handleStaticDemoRequest } from '../demoBackend';
import type {
  BlindBoxOpenResult,
  ChatMessage,
  CheckoutQuote,
  ExtractedRequirements,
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

  it('extracts deliveryTimeLimit, avoids sub-min-order addon items, and keeps quote/order prices aligned', async () => {
    const chatRes = await handleStaticDemoRequest<{
      conversationId: string;
      message: ChatMessage;
      extractedRequirements: ExtractedRequirements;
    }>('/api/chat', {
      method: 'POST',
      body: JSON.stringify({ message: '20块以内不辣半小时内送到', resetRequirements: true }),
    });

    expect(chatRes.extractedRequirements.deliveryTimeLimit).toBe(30);
    expect(chatRes.extractedRequirements.budget?.max).toBe(20);
    expect(chatRes.extractedRequirements.spiceLevel).toBe('none');

    const recs = chatRes.message.recommendations || [];
    expect(recs.length).toBeGreaterThanOrEqual(3);
    for (const rec of recs) {
      expect(rec.pricing?.meetsMinOrder).toBe(true);
      expect(rec.menuItems[0]?.name).not.toBe('现磨冰豆浆');
    }

    const top = recs[0];
    const cartItems = top.menuItems.map((mi, idx) => ({
      id: `cart-${idx}`,
      restaurant: top.restaurant,
      menuItem: mi,
      quantity: 1,
      unitPrice: mi.price,
      boxFee: mi.boxFee ?? 0,
    }));

    const topQuote = await handleStaticDemoRequest<CheckoutQuote>('/api/orders/quote', {
      method: 'POST',
      body: JSON.stringify({ useCoupon: true, items: cartItems }),
    });
    expect(topQuote.estimatedAfterCoupon).toBe(top.totalPrice);

    const topOrder = await handleStaticDemoRequest<Order>('/api/orders', {
      method: 'POST',
      body: JSON.stringify({
        useCoupon: true,
        address: '示范商圈 · 美食广场',
        items: cartItems,
      }),
    });
    expect(topOrder.total).toBe(top.totalPrice);
  });
});
