"use client";
import { AI_CONSENT_VERSION, ONBOARDING_TERMS_VERSION } from "../../shared/ai-consent";


import { getEntryMethodIconSrc } from "@/lib/entry-method-icons";

import dynamic from "next/dynamic";
import type { ChangeEvent } from "react";
import { UploadSourceButtons } from "@/components/upload-source-buttons";
import { PUBLIC_IMPORT_ACCEPT } from "@/lib/import-format-policies";
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { PageFileDropZone } from "@/components/page-file-drop-zone";
import { analyticsOnceKey, PostHogEvent } from "@/components/posthog-analytics";
import type { UploadInsightsSummary } from "@/components/upload-insights-toast";
import { type PricingMarket } from "@/lib/public-plan-comparison";
import { OnboardingPlanOffers } from './onboarding-plan-offers';
import upgradeStyles from './onboarding-plan-offers.module.css';
import { onboardingCanConnect, readOnboardingUpgradeDraft } from '../../shared/onboarding-upgrade';
import type { CloverPlanTier } from '../../shared/plan-catalog';
import { CloverRouteLoadingScreen } from "@/components/clover-route-loading-screen";
import { CurrencySelector } from "@/components/currency-selector";
import { getCurrencyCatalogCodes, getCurrencyCatalogOption } from "@/lib/currencies";
import {
  normalizeRegionalPreferences,
  persistRegionalPreferences,
  type RegionalPreferences,
} from "@/lib/regional-preferences";

const ImportFilesModal = dynamic(
  () => import("@/components/import-files-modal").then((module) => module.ImportFilesModal),
  { ssr: false }
);

type OnboardingFormProps = {
  initialTermsAccepted?: boolean;
  workspaceId: string;
  billingCustomerId: string;
  workspaceAccounts: Array<{
    id: string;
    name: string;
    institution: string | null;
    type: string;
  }>;
  currentExperience?: string | null;
  upgradeForPro?: boolean;
  upgradeInterval?: "monthly" | "annual";
  paypalClientId?: string | null;
  paypalMonthlyPlanId?: string | null;
  paypalAnnualPlanId?: string | null;
  paypalBuyerCountry?: string | null;
  pricingMarket?: PricingMarket;
  completionUrl?: string;
  regionalDefaults: RegionalPreferences;
  initialPlanTier?: CloverPlanTier;
  customerEmail?: string;
  paddleClientToken?: string | null;
  paddleEnvironment?: 'sandbox' | 'live';
};

const jsonHeaders = { "Content-Type": "application/json" };

export function OnboardingForm({
  workspaceId,
  billingCustomerId,
  workspaceAccounts,
  currentExperience = null,
  upgradeForPro = false,
  upgradeInterval = "annual",
  paypalClientId = null,
  paypalMonthlyPlanId = null,
  paypalAnnualPlanId = null,
  paypalBuyerCountry = null,
  pricingMarket = "global",
  completionUrl = "/dashboard",
  regionalDefaults,
  initialTermsAccepted = false,
  initialPlanTier = 'free', customerEmail = '', paddleClientToken = null, paddleEnvironment = 'sandbox',
}: OnboardingFormProps) {
  const router = useRouter();
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const libraryInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [planTier, setPlanTier] = useState(initialPlanTier);
  const [checkoutPending, setCheckoutPending] = useState(false);
  const [draftReady, setDraftReady] = useState(false);
  const legacyDraftKey = `clover:onboarding-upgrade:v1:${billingCustomerId}`;
  const draftKey = `clover:onboarding-upgrade:v2:${billingCustomerId}`;
  useEffect(() => {
    try {
      const legacyDraft = readOnboardingUpgradeDraft(sessionStorage.getItem(legacyDraftKey));
      if (sessionStorage.getItem(draftKey) === "pending" || legacyDraft?.pending) {
        setAccountMethod("connect");
        setCheckoutPending(!onboardingCanConnect(initialPlanTier));
      }
    } catch { /* In-memory setup still works without browser storage. */ }
    setDraftReady(true);
  }, [draftKey, legacyDraftKey, initialPlanTier]);

  useEffect(() => {
    if (!draftReady) return;
    try {
      if (checkoutPending) sessionStorage.setItem(draftKey, "pending");
      else sessionStorage.removeItem(draftKey);
      sessionStorage.removeItem(legacyDraftKey);
    } catch { /* Checkout can still be verified without browser storage. */ }
  }, [checkoutPending, draftKey, draftReady, legacyDraftKey]);
  const [isPending, startTransition] = useTransition();
  const [isCompleting, setIsCompleting] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [accountMethod, setAccountMethod] = useState<"connect" | "upload" | "manual">(upgradeForPro ? "connect" : "upload");
  const [importSeedFiles, setImportSeedFiles] = useState<File[] | null>(null);
  const [regionalPreferences, setRegionalPreferences] = useState<RegionalPreferences>(regionalDefaults);
  const [currencyError, setCurrencyError] = useState<string | null>(null);
  const [accepted,setAccepted] = useState(false);
  const [termsSaved, setTermsSaved] = useState(initialTermsAccepted);
  const [isSavingCurrency, setIsSavingCurrency] = useState(false);

  const getBrowserRegionalDefaults = (preferences = regionalPreferences) =>
    normalizeRegionalPreferences({
      ...preferences,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || preferences.timeZone,
      locale: navigator.languages?.[0] || navigator.language || preferences.locale,
    });

  useEffect(() => {
    const resolved = normalizeRegionalPreferences({
      ...regionalDefaults,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || regionalDefaults.timeZone,
      locale: navigator.languages?.[0] || navigator.language || regionalDefaults.locale,
    });
    setRegionalPreferences(resolved);
    persistRegionalPreferences(resolved);
    // The server-provided defaults change only when this onboarding page is recreated.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [regionalDefaults]);

  const selectedCurrency = getCurrencyCatalogOption(regionalPreferences.baseCurrency);

  const planOffers = <OnboardingPlanOffers embedded customerId={billingCustomerId} email={customerEmail} paddleClientToken={paddleClientToken} paddleEnvironment={paddleEnvironment} paypalClientId={paypalClientId} paypalBuyerCountry={paypalBuyerCountry} interval={upgradeInterval} pending={checkoutPending}
    onPending={() => setCheckoutPending(true)}
    onVerified={tier => { setPlanTier(tier); setCheckoutPending(false); setMessage(`${tier === 'premium' ? 'Pro' : 'Plus'} access verified. Bank connections are ready.`); }} />;

  const persistOnboarding = async (startAction: "import" | "skip" | "connect" | "manual") => {
    const preferences = getBrowserRegionalDefaults();
    persistRegionalPreferences(preferences);
    const payload = JSON.stringify({
      startAction,
      skipped: startAction === "skip",
      regionalPreferences: preferences,
    });

    const response = await fetch("/api/onboarding", {
      method: "POST",
      headers: jsonHeaders,
      body: payload,
      keepalive: true,
    });
    if (!response.ok) {
      const result = (await response.json().catch(() => null)) as { error?: string } | null;
      throw new Error(result?.error || "Unable to finish Clover setup.");
    }
    try { sessionStorage.removeItem(draftKey); } catch {}
  };

  const saveRegionalPreferences = async (baseCurrency: string) => {
    const preferences = getBrowserRegionalDefaults({ ...regionalPreferences, baseCurrency, detectionSource: "manual" });
    const response = await fetch("/api/onboarding", {
      method: "PATCH",
      headers: jsonHeaders,
      body: JSON.stringify({ regionalPreferences: preferences }),
    });
    if (!response.ok) {
      const result = (await response.json().catch(() => null)) as { error?: string } | null;
      throw new Error(result?.error || "Unable to save your default currency.");
    }
    persistRegionalPreferences(preferences);
    return preferences;
  };

  const openImportFiles = (files: File[]) => {
    if (isSavingCurrency || files.length === 0) {
      return;
    }

    startTransition(() => {
      setMessage(`Opening ${files.length === 1 ? files[0].name : `${files.length} files`}...`);
      setImportSeedFiles(files);
      setImportOpen(true);
    });
  };

  const handleFilePickerChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    openImportFiles(files);
  };

  const handleSkip = () => {
    setIsCompleting(true);
    setMessage(completionUrl === "/dashboard" ? "Opening your dashboard..." : "Opening your Circle invitation...");
    void persistOnboarding("skip")
      .then(() => router.replace(completionUrl))
      .catch((error) => {
        setIsCompleting(false);
        setMessage(error instanceof Error ? error.message : "Unable to finish Clover setup.");
      });
  };

  const uploadStep = (
    <>
      <h3>Set up Clover</h3>
      <div className={upgradeStyles.firstChoices} role="group" aria-label="Add your accounts">
        {(['connect','upload'] as const).map(method => <button type="button" key={method} id={`onboarding-${method}`} aria-pressed={accountMethod===method} onClick={()=>setAccountMethod(method)}><img src={getEntryMethodIconSrc(method)} width={32} height={32} alt="" /><strong>{method==='connect'?'Connect a bank':'Upload documents'}</strong><span>{method==='connect'?onboardingCanConnect(planTier)?'Sync when you choose':'Plus or Pro':'Statements and receipts'}</span></button>)}
      </div>
      <button type="button" className={upgradeStyles.manual} id="onboarding-manual" onClick={()=>setAccountMethod('manual')}>Add a transaction manually →</button>
      <div role="tabpanel" id={`onboarding-${accountMethod}-panel`} aria-labelledby={`onboarding-${accountMethod}`} className="onboarding-account-method">
        {accountMethod === "upload" ? <>
          <h4>Add a statement or receipt</h4>
          <PageFileDropZone enabled={!importOpen && !isSavingCurrency} title="Add a statement or receipt" subtitle="Drop a file to get started." onFilesDropped={openImportFiles} />
          <button type="button" className="onboarding-desktop-drop" disabled={isSavingCurrency} onClick={() => fileInputRef.current?.click()} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); openImportFiles(Array.from(event.dataTransfer.files)); }}>Drop files here or choose files</button>
          <div className="onboarding-mobile-sources"><UploadSourceButtons onFiles={() => { if (!isSavingCurrency) fileInputRef.current?.click(); }} onCamera={() => { if (!isSavingCurrency) photoInputRef.current?.click(); }} onLibrary={() => { if (!isSavingCurrency) libraryInputRef.current?.click(); }} /></div>
          <input ref={photoInputRef} className="sr-only" type="file" accept="image/*" capture="environment" onChange={handleFilePickerChange} />
          <input ref={libraryInputRef} className="sr-only" type="file" accept="image/*" multiple onChange={handleFilePickerChange} />
          <input ref={fileInputRef} className="sr-only" type="file" accept={PUBLIC_IMPORT_ACCEPT} multiple onChange={handleFilePickerChange} />
        </> : <>
          <h4>{accountMethod === "connect" ? "Connect a supported bank" : "Add a transaction manually"}</h4>
          <p className="onboarding-card__copy">{accountMethod === "connect" ? "Choose your bank and securely link the accounts you want to see in Clover." : "Record something you spent or earned. You can use Cash and add other accounts later."}</p>
          {accountMethod === "connect" && !onboardingCanConnect(planTier) ? <div className={upgradeStyles.upsell}><p>Choose Plus or Pro to connect your bank. You can also upload documents on Free.</p>{planOffers}</div> : null}
          {accountMethod !== "connect" || onboardingCanConnect(planTier) ? <button className="button button-primary" type="button" disabled={isCompleting || isSavingCurrency} onClick={() => {
            const method = accountMethod;
            if (method === 'connect' && !onboardingCanConnect(planTier)) return;
            setIsCompleting(true);
            void persistOnboarding(method).then(() => router.replace(method === "manual" ? "/transactions?manual=1" : `/accounts/new?onboarding=${method}`)).catch(error => { setIsCompleting(false); setMessage(error instanceof Error ? error.message : "Unable to continue setup."); });
          }}>{accountMethod === "connect" ? "Connect a bank" : "Add transaction"}</button> : null}
        </>}
      </div>

      <div className="onboarding-currency">
        <div className="onboarding-currency__copy">
          <strong>Default currency</strong>
          <span>
            {regionalPreferences.detectionSource === "manual"
              ? `${selectedCurrency.name} will be used for your starter Cash account.`
              : `Suggested from your location or device. You can change it now.`}
          </span>
        </div>
        <CurrencySelector
          value={regionalPreferences.baseCurrency}
          options={getCurrencyCatalogCodes()}
          disabled={isSavingCurrency}
          onChange={(baseCurrency) => {
            if (isSavingCurrency || baseCurrency === regionalPreferences.baseCurrency) return;
            setIsSavingCurrency(true);
            setCurrencyError(null);
            void saveRegionalPreferences(baseCurrency)
              .then(setRegionalPreferences)
              .catch((error) => setCurrencyError(error instanceof Error ? error.message : "Unable to save your default currency."))
              .finally(() => setIsSavingCurrency(false));
          }}
          showFullName
          ariaLabel="Select your default currency"
          className="onboarding-currency__selector"
          buttonClassName="onboarding-currency__button"
          menuClassName="onboarding-currency__menu"
          showGroupedSections
          portalMenu
        />
      </div>
      {currencyError ? <p className="onboarding-currency__error" role="alert">{currencyError}</p> : null}

      <div className="onboarding-actions onboarding-actions--upload">
        <div className="onboarding-actions__group onboarding-actions__group--secondary">
          <button className="button button-secondary" type="button" disabled={isPending || isSavingCurrency} onClick={handleSkip}>
            Skip for now
          </button>
        </div>
      </div>
    </>
  );

  if (!termsSaved) return <section className="glass onboarding-card">
    <h1>Terms &amp; Conditions</h1><p>Clover uses OpenAI to read files you choose and answer questions using relevant financial records. You can turn off cloud AI in Settings.</p>
    <label><input type="checkbox" checked={accepted} onChange={event=>setAccepted(event.target.checked)}/> I accept the <a href="/terms-of-service#automation" target="_blank" rel="noopener">Terms &amp; Conditions</a></label>
    <button className="button button-primary" disabled={!accepted || isSavingCurrency} onClick={async()=>{
      setIsSavingCurrency(true);
      try {
        const response=await fetch("/api/settings/ai-consent",{method:"POST",headers:jsonHeaders,body:JSON.stringify({allow:true,version:AI_CONSENT_VERSION,termsVersion:ONBOARDING_TERMS_VERSION})});
        if (!response.ok) throw Error();
        setTermsSaved(true);setMessage(null);
      } catch {setMessage("Unable to save acceptance. Please try again.");} finally {setIsSavingCurrency(false);}
    }}>Continue</button>{message && <p role="alert">{message}</p>}
  </section>;

  if (isCompleting) {
    return <CloverRouteLoadingScreen label="Clover" viewport />;
  }

  return (
    <>
      <PostHogEvent
        event="onboarding_started"
        onceKey={analyticsOnceKey("onboarding_started", "session")}
        properties={{
          current_experience: currentExperience ?? null,
        }}
      />
      <section className="glass onboarding-card onboarding-card--plans">
        <div className="onboarding-card__brand" aria-label="Clover">
          <img className="onboarding-card__mark" src={accountMethod === "connect" ? "/assets/mascots/velvet-banks.webp" : accountMethod === "upload" ? "/assets/mascots/velvet-receipt.webp" : "/assets/mascots/velvet-manual.webp"} alt="" aria-hidden="true" loading="eager" fetchPriority="high" />
        </div>

        {uploadStep}
        {message ? <p className="onboarding-card__message">{message}</p> : null}
      </section>

      {importOpen ? (
        <ImportFilesModal
          open
          workspaceId={workspaceId}
          accounts={workspaceAccounts}
          defaultAccountId={workspaceAccounts.find((account) => account.type !== "cash")?.id ?? workspaceAccounts[0]?.id ?? null}
          showManualTransactionLink={false}
          initialFiles={importSeedFiles}
          onInitialFilesConsumed={() => setImportSeedFiles(null)}
          onClose={() => {
            setImportOpen(false);
            setImportSeedFiles(null);
            setMessage("");
          }}
          onImported={async (summary: UploadInsightsSummary) => {
            if (summary.optimistic) {
              return;
            }

            try {
              setIsCompleting(true);
              await persistOnboarding("import");
              setMessage(completionUrl === "/dashboard" ? "Import complete. Taking you to the dashboard." : "Import complete. Opening your Circle invitation.");
              router.replace(completionUrl);
            } catch (error) {
              setIsCompleting(false);
              setMessage(error instanceof Error ? error.message : "Unable to finish Clover setup.");
            }
          }}
        />
      ) : null}
    </>
  );
}
