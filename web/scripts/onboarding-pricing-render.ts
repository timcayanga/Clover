import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { normalizeRegionalPreferences } from '@/lib/regional-preferences';

const require = createRequire(import.meta.url);
require.extensions['.css'] = (module: any) => {
  module.exports = new Proxy({}, { get: (_target, key) => key === '__esModule' ? false : String(key) });
};
const { OnboardingForm } = require('../components/onboarding-form');

for (const interval of ['monthly', 'annual'] as const) {
  const render = (initialPlanTier: 'free' | 'pro' | 'premium', opts = { initialTermsAccepted: true, upgradeForPro: false }) =>
    renderToStaticMarkup(React.createElement(AppRouterContext.Provider, { value: {} as any },
      React.createElement(OnboardingForm, {
        ...opts,
        workspaceId: 'qa',
        billingCustomerId: 'qa',
        workspaceAccounts: [],
        initialPlanTier,
        upgradeInterval: interval,
        regionalDefaults: normalizeRegionalPreferences({}),
      }),
    ));

  const terms = render('free', { initialTermsAccepted: false, upgradeForPro: false });
  assert.match(terms, /I accept the/);
  assert.doesNotMatch(terms, /Set up Clover/);

  for (const tier of ['free', 'pro', 'premium'] as const) {
    const setup = render(tier);
    assert.match(setup, /Set up Clover/);
    assert.match(setup, /Default currency/);
    assert.match(setup, /id="onboarding-upload" aria-pressed="true"/);
    assert.doesNotMatch(setup, /How comfortable are you|Choose Plus or Pro|Continue with Free/);
  }

  const offer = render('free', { initialTermsAccepted: true, upgradeForPro: true });
  assert.match(offer, /Choose Plus or Pro/);
  assert.match(offer, /2 linked bank accounts/);
  assert.match(offer, /5 linked bank accounts/);
  assert.match(offer, /Loading price/);
  assert.doesNotMatch(offer, /free trial|USD 2\.99|USD 29\.99/i);
  assert.match(offer, new RegExp('aria-pressed="true"[^>]*>' + (interval === 'monthly' ? 'Monthly' : 'Annually')));
}
console.log('PASS actual onboarding SSR: direct setup for each tier, regional currency, and both verified-price offer choices in the contextual bank path.');
