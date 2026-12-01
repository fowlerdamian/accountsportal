import { BrowserRouter, Routes, Route, Navigate, useParams, useLocation } from 'react-router-dom'
import { lazy, Suspense, useEffect } from 'react'
import { QueryClient } from '@tanstack/react-query'
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client'
import { createSyncStoragePersister } from '@tanstack/query-sync-storage-persister'
import { AuthProvider, useAuth } from './context/AuthContext.jsx'
import { AuthProvider as GuideAuthProvider } from './apps/Guide/contexts/AuthContext'
import ProtectedRoute from './components/ProtectedRoute.jsx'
import Layout from './components/Layout.jsx'
import GlobalChat from './components/GlobalChat'
import LoginPage from './components/LoginPage.jsx'
import PortalDashboard from './pages/Dashboard.jsx'
import Settings from './pages/Settings.jsx'
import ResetPassword from './pages/ResetPassword.jsx'
import { APPS } from './config/apps.js'
import { TaskDock } from './components/TaskDock'
import { GlobalShortcuts } from './components/GlobalShortcuts'
import { GlobalMentions } from './components/GlobalMentions'
import { DelegatePromptDialog } from './apps/Tasks/components/DelegatePromptDialog'

// App modules are code-split: each route chunk loads on first visit instead of
// shipping every app (recharts, three.js, jspdf, …) in one bundle on refresh.
const ProfitProcessor = lazy(() => import('./apps/ProfitProcessor/index.jsx'))
const PurchaseOrders = lazy(() => import('./apps/PurchaseOrders/index.jsx'))
const InvoiceList = lazy(() => import('./apps/Logistics/components/InvoiceList.jsx'))
const InvoiceDetail = lazy(() => import('./apps/Logistics/components/InvoiceDetail.jsx'))
const Carriers = lazy(() => import('./apps/Logistics/components/Carriers.jsx'))
const Disputes = lazy(() => import('./apps/Logistics/components/Disputes.jsx'))
const TrackingLookup = lazy(() => import('./apps/Logistics/components/TrackingLookup.jsx'))
const SupportApp = lazy(() => import('./apps/Support/SupportApp'))
const Sales = lazy(() => import('./apps/Sales/index.jsx'))
const Marketing = lazy(() => import('./apps/Marketing/index.jsx'))
const Community = lazy(() => import('./apps/Community/index'))
const ComplianceApp = lazy(() => import('./apps/Compliance/index'))
const XeroChat = lazy(() => import('./apps/Xero/index'))
const Cin7Chat = lazy(() => import('./apps/Cin7/index'))
const AccountsLayout = lazy(() => import('./apps/Accounts/AccountsLayout'))
const ChatFunctions = lazy(() => import('./apps/Accounts/ChatFunctions.jsx'))
const SamApprovals = lazy(() => import('./apps/Accounts/SamApprovals.jsx'))
const FinanceDashboard = lazy(() => import('./apps/Accounts/finance/FinanceDashboard.jsx'))
const RevenueTargets = lazy(() => import('./apps/Accounts/finance/RevenueTargets.jsx'))
const CashFlow = lazy(() => import('./apps/Accounts/finance/CashFlow.jsx'))
const StatBreakdown = lazy(() => import('./apps/Accounts/finance/StatBreakdown.jsx'))
const StockTurn = lazy(() => import('./apps/Accounts/finance/StockTurn.jsx'))

// Contractor Hub
const ContractorsList = lazy(() => import('./apps/ContractorHub/pages/ContractorsList'))
const ContractorProfile = lazy(() => import('./apps/ContractorHub/pages/ContractorProfile'))
const ProjectsList = lazy(() => import('./apps/ContractorHub/pages/ProjectsList'))
const ProjectView = lazy(() => import('./apps/ContractorHub/pages/ProjectView'))
const HubSettings = lazy(() => import('./apps/ContractorHub/pages/HubSettings'))
const Drawings = lazy(() => import('./apps/ContractorHub/pages/Drawings'))

// Tasks (staff_tasks app)
const TasksApp = lazy(() => import('./apps/Tasks/TasksApp'))
const TaskWidget = lazy(() => import('./apps/Tasks/pages/TaskWidget'))

// Guide Portal
const AdminLayout = lazy(() => import('./apps/Guide/admin/AdminLayout').then((m) => ({ default: m.AdminLayout })))
const GuidesList = lazy(() => import('./apps/Guide/pages/admin/GuidesList'))
const GuideEditor = lazy(() => import('./apps/Guide/pages/admin/GuideEditor'))
const GuideShare = lazy(() => import('./apps/Guide/pages/admin/GuideShare'))
const GuideReports = lazy(() => import('./apps/Guide/pages/admin/Reports'))
const GuideSupport = lazy(() => import('./apps/Guide/pages/admin/Support'))
const GuideFeedback = lazy(() => import('./apps/Guide/pages/admin/Feedback'))
const GuideSettings = lazy(() => import('./apps/Guide/pages/admin/Settings'))
const GuideCategories = lazy(() => import('./apps/Guide/pages/admin/Categories'))
const GuideBrands = lazy(() => import('./apps/Guide/pages/admin/Brands'))
const GuideUsers = lazy(() => import('./apps/Guide/pages/admin/Users'))
const GuideDeliveries = lazy(() => import('./apps/Guide/pages/admin/Deliveries'))
const GuideViewer = lazy(() => import('./apps/Guide/pages/guide/GuideViewer'))
// Chrome-free DYMO label render route, loaded in a hidden iframe by printLabels().
const LabelPrint = lazy(() => import('./pages/LabelPrint'))
const BarcodeLabelPrint = lazy(() => import('./pages/BarcodeLabelPrint'))
const LabelStation = lazy(() => import('./pages/LabelStation'))
// Warehouse — barcode labels (Cin7 lookup, PDF / DYMO), manual shipping labels and future stock tools.
const Warehouse = lazy(() => import('./apps/Warehouse/index.jsx'))

// Shown while a route chunk downloads (first visit to an app only).
// Old /sales-support/... links land on the same page under /sales.
function SalesSupportRedirect() {
  const { '*': rest = '' } = useParams()
  const { search } = useLocation()
  return <Navigate to={`/sales${rest ? `/${rest}` : ''}${search}`} replace />
}

function RouteFallback() {
  return (
    <div style={{
      height: '100%', minHeight: '40vh', display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: '#0a0a0a', color: '#666', fontFamily: '"JetBrains Mono", monospace', fontSize: 12,
    }}>
      Loading…
    </div>
  )
}

// Public guide viewer at /:slug. On the staff host that pattern also catches any
// mistyped one-segment portal URL, so a signed-in staff member whose "slug"
// matches no guide goes to the dashboard instead of a customer "not available" card.
function PublicGuide() {
  const { user } = useAuth()
  const staffHost = !window.location.hostname.startsWith('guide.')
  return (
    <GuideAuthProvider>
      <GuideViewer notFoundFallback={staffHost && user ? <Navigate to="/dashboard" replace /> : undefined} />
    </GuideAuthProvider>
  )
}

// Redirect old viewer URL formats to the current /:slug public route
function SlugRedirect() {
  const { slug } = useParams()
  return <Navigate to={`/${slug}`} replace />
}

// On guide subdomains (guide.trailbait.com.au etc.), any /guide/:slug path
// is a legacy QR-code URL — redirect to the public viewer.
// On the admin domain, render the normal protected admin routes.
function GuideAppRouter() {
  const params = useParams()
  const rest = params['*'] || ''
  if (window.location.hostname.startsWith('guide.') && rest) {
    const slug = rest.split('/')[0]
    return <Navigate to={`/${slug}`} replace />
  }
  return (
    <ProtectedRoute>
      <GuideAuthProvider>
        <Routes>
          <Route element={<AdminLayout />}>
            <Route index element={<GuidesList />} />
            {/* Dashboard + All Guides merged into one page at /guide */}
            <Route path="guides" element={<Navigate to="/guide" replace />} />
            <Route path="guides/:id" element={<GuideEditor />} />
            <Route path="guides/:id/edit" element={<GuideEditor />} />
            <Route path="guides/:id/share" element={<GuideShare />} />
            <Route path="reports" element={<GuideReports />} />
            <Route path="support" element={<GuideSupport />} />
            <Route path="feedback" element={<GuideFeedback />} />
            <Route path="settings" element={<GuideSettings />} />
            <Route path="categories" element={<GuideCategories />} />
            <Route path="brands" element={<GuideBrands />} />
            <Route path="users" element={<GuideUsers />} />
            <Route path="deliveries" element={<GuideDeliveries />} />
          </Route>
        </Routes>
      </GuideAuthProvider>
    </ProtectedRoute>
  )
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // PostgREST errors (PGRST*) are deterministic — no row, bad filter — so
      // retrying only delays the "not found" state on the public guide viewer.
      retry: (count, err) => !String(err?.code ?? '').startsWith('PGRST') && count < 2,
    },
  },
})

// Queries listed here are saved to localStorage so the page paints from the last
// result while the refetch runs (the DB is in ap-south-1, ~300 ms per round trip
// from Sydney). Each persisted query needs gcTime >= PERSIST_MAX_AGE or it is
// dropped from the saved cache when unmounted. Cleared on sign-out (AuthContext).
export const PERSIST_STORAGE_KEY = 'portal-query-cache'
const PERSIST_MAX_AGE = 24 * 60 * 60_000
const PERSISTED_QUERY_KEYS = new Set(['stat-breakdown'])
const persistOptions = {
  persister: createSyncStoragePersister({ storage: window.localStorage, key: PERSIST_STORAGE_KEY }),
  maxAge: PERSIST_MAX_AGE,
  dehydrateOptions: {
    shouldDehydrateQuery: (q) => q.state.status === 'success' && PERSISTED_QUERY_KEYS.has(q.queryKey[0]),
  },
}

// First match wins — sub-pages are listed first, then every app in the
// registry (config/apps.js) supplies its own top-level title.
const PATH_TITLES = [
  ['/accounts/xero',         'Xero'],
  ['/accounts/sam',          'Sam'],
  ['/logistics/invoices',    'Invoices'],
  ['/logistics/settings',    'Settings'],
  ['/logistics/disputes',    'Disputes'],
  ['/logistics/tracking',    'Tracking Lookup'],
  ['/sales/opportunities',   'Opportunities'],
  ['/support/customers',     'Customers'],
  ['/projects/ideas',        'Ideas'],
  ['/projects/archive',      'Archive'],
  ['/projects/drawings',     'Drawings'],
  ...APPS.map(app => [app.route, app.name]),
  ['/labels',                'Labels'],
  ['/dashboard',             'Dashboard'],
  ['/login',                 'Login'],
]

function DocumentTitle() {
  const { pathname } = useLocation()
  useEffect(() => {
    const match = PATH_TITLES.find(([prefix]) => pathname === prefix || pathname.startsWith(prefix + '/'))
    document.title = match ? `${match[1]} — Staff Portal` : 'Staff Portal'
  }, [pathname])
  return null
}

// Global chrome mounted above the router. The pinned desktop widget
// (/tasks/widget) is intentionally chrome-free — no floating "Ask AI" button
// and no bottom task dock — so those are suppressed on that route.
// Staff-only: nothing mounts for anonymous visitors or on the customer guide
// subdomains (guide.*), so the public viewer carries no document-wide
// listeners, shortcuts or dialogs.
function PortalChrome() {
  const { pathname } = useLocation()
  const { user } = useAuth()
  // Chrome-free routes: the pinned task widget, the label print frame and the print station.
  const isWidget = pathname === '/tasks/widget' || pathname === '/labels/print' || pathname === '/labels/print-barcode' || pathname === '/labels/station'
  const isGuideHost = typeof window !== 'undefined' && window.location.hostname.startsWith('guide.')
  if (!user || isGuideHost) return null
  return (
    <>
      {!isWidget && <GlobalChat />}
      {!isWidget && <TaskDock />}
      <GlobalShortcuts />
      <GlobalMentions />
      <DelegatePromptDialog />
    </>
  )
}

export default function App() {
  return (
    <PersistQueryClientProvider client={queryClient} persistOptions={persistOptions}>
      <BrowserRouter>
        <AuthProvider>
          <DocumentTitle />
          <PortalChrome />
          <Suspense fallback={<RouteFallback />}>
          <Routes>
            {/* Public */}
            <Route path="/login" element={<LoginPage />} />
            <Route path="/reset-password" element={<ResetPassword />} />

            {/* Support Hub */}
            <Route path="/support/*" element={<ProtectedRoute><SupportApp /></ProtectedRoute>} />

            {/* DYMO label print route — label markup only; see src/lib/labels/printLabels.ts */}
            <Route path="/labels/print" element={<ProtectedRoute><LabelPrint /></ProtectedRoute>} />
            {/* Warehouse barcode label on the DYMO — same pipeline; see src/pages/BarcodeLabelPrint.tsx */}
            <Route path="/labels/print-barcode" element={<ProtectedRoute><BarcodeLabelPrint /></ProtectedRoute>} />
            {/* Print station — kept open in kiosk Chrome next to the LabelWriter; see tools/label-station.cmd */}
            <Route path="/labels/station" element={<ProtectedRoute><LabelStation /></ProtectedRoute>} />

            {/* Redirect old /guide/view/:slug viewer URLs → new public /:slug route */}
            <Route path="/guide/view/:slug" element={<SlugRedirect />} />

            {/* Guide Portal — public viewer */}
            <Route path="/:slug" element={<PublicGuide />} />

            {/* Guide Portal — protected admin */}
            <Route path="/guide/*" element={<GuideAppRouter />} />

            {/* Projects (Contractor Hub) */}
            <Route
              path="/projects/*"
              element={
                <ProtectedRoute>
                  <GuideAuthProvider>
                    <Routes>
                      <Route index element={<Navigate to="/projects/list" replace />} />
                      <Route path="contractors" element={<ContractorsList />} />
                      <Route path="contractors/:id" element={<ContractorProfile />} />
                      <Route path="list" element={<ProjectsList />} />
                      <Route path="ideas" element={<ProjectsList bucket="ideas" />} />
                      <Route path="archive" element={<ProjectsList bucket="archive" />} />
                      <Route path="completed" element={<Navigate to="/projects/archive" replace />} />
                      <Route path="list/:id" element={<ProjectView />} />
                      <Route path="drawings" element={<Drawings />} />
                      <Route path="settings" element={<HubSettings />} />
                    </Routes>
                  </GuideAuthProvider>
                </ProtectedRoute>
              }
            />

            {/* Tasks — pinned desktop-widget view (chrome-free). Must come
                before /tasks/* so it isn't swallowed by the Tasks layout. */}
            <Route
              path="/tasks/widget"
              element={
                <ProtectedRoute>
                  <TaskWidget />
                </ProtectedRoute>
              }
            />

            {/* Tasks (staff_tasks) — has its own layout, sits outside the
                generic Layout shell like Projects/Support/Guide. */}
            <Route
              path="/tasks/*"
              element={
                <ProtectedRoute>
                  <TasksApp />
                </ProtectedRoute>
              }
            />

            {/* Portal — dashboard + apps */}
            <Route
              path="/"
              element={
                <ProtectedRoute>
                  <Layout />
                </ProtectedRoute>
              }
            >
              <Route index element={<Navigate to="/dashboard" replace />} />
              <Route path="dashboard" element={<PortalDashboard />} />
              {/* Manage Access merged into Settings → Users. */}
              <Route path="dashboard/settings" element={<Navigate to="/settings" replace />} />
              <Route path="settings" element={<Settings />} />
              <Route path="accounts" element={<AccountsLayout />}>
                <Route index element={<FinanceDashboard />} />
                <Route path="cashflow" element={<CashFlow />} />
                <Route path="targets" element={<RevenueTargets />} />
                <Route path="stats" element={<StatBreakdown />} />
                <Route path="stock-turn" element={<StockTurn />} />
                <Route path="profit" element={<ProfitProcessor />} />
                {/* Old direct link to the dashboard now lives at the index. */}
                <Route path="finance" element={<Navigate to="/accounts" replace />} />
                <Route path="xero" element={<XeroChat />} />
                <Route path="cin7" element={<Cin7Chat />} />
                <Route path="chat-functions" element={<ChatFunctions />} />
                <Route path="sam" element={<SamApprovals />} />
              </Route>
              <Route path="logistics" element={<Navigate to="/logistics/invoices" replace />} />
              <Route path="logistics/invoices" element={<InvoiceList />} />
              <Route path="logistics/invoices/:id" element={<InvoiceDetail />} />
              <Route path="logistics/settings" element={<Carriers />} />
              <Route path="logistics/carriers" element={<Navigate to="/logistics/settings" replace />} />
              <Route path="logistics/disputes" element={<Disputes />} />
              {/* Manual shipping label moved to the Warehouse tile (2026-09-16). */}
              <Route path="logistics/manual-label" element={<Navigate to="/warehouse/manual-label" replace />} />
              <Route path="logistics/tracking" element={<TrackingLookup />} />
              <Route path="warehouse/*" element={<Warehouse />} />
              {/* Old direct link to the barcode tool. */}
              <Route path="labels/barcode" element={<Navigate to="/warehouse/barcodes" replace />} />
              <Route path="purchase-orders" element={<PurchaseOrders />} />
              <Route path="sales/*" element={<Sales />} />
              {/* Sales Support and Opportunities merged into Sales (2026-10-12). */}
              <Route path="sales-support/*" element={<SalesSupportRedirect />} />
              <Route path="opportunities" element={<Navigate to="/sales/opportunities" replace />} />
              <Route path="marketing/*" element={<Marketing />} />
              <Route path="community/*" element={<Community />} />
              <Route path="compliance/*" element={<GuideAuthProvider><ComplianceApp /></GuideAuthProvider>} />
            </Route>

            {/* Catch-all */}
            <Route path="*" element={<Navigate to="/dashboard" replace />} />
          </Routes>
          </Suspense>
        </AuthProvider>
      </BrowserRouter>
    </PersistQueryClientProvider>
  )
}
