import { useCallback, useEffect, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  Bell,
  BriefcaseBusiness,
  House,
  Boxes,
  Calculator,
  CalendarClock,
  ClipboardList,
  Coins,
  FolderOpen,
  Gauge,
  type LucideIcon,
  Map,
  Plus,
  Menu,
  Rocket,
  Search,
  Settings as SettingsIcon,
  ShieldCheck,
  Stethoscope,
  Sprout,
  TrendingUp,
  Users,
  Wheat,
} from 'lucide-react';
import { QuickCreateMenu } from '@/components/saas';
import { HorsesIcon } from '@/components/icons';
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { GlobalCreateDrawer, createActions } from '@/components/saas/flows';
import { canonicalRoutes } from '@/lib/routeCanon';
import { billingPath } from '@/lib/billingRoutes';
import { buyerFollowUpPath } from '@/lib/buyerRoutes';
import { buildCareBoardRows } from '@/lib/dashboardOps';
import { buildExpiryRadar, expiryBellCount } from '@/lib/documentExpiry';
import { isSupabaseConfigured } from '@/lib/platformConfig';
import { useCloudStore } from '@/store/useCloudStore';
import { useOwnerAccess } from '@/hooks/useOwnerAccess';
import { useUiStore } from '@/store/useUiStore';
import { useXbarStore } from '@/store/useXbarStore';
import { documentsForReview } from '@/features/documents/review';
import { readBrowserStorage, writeBrowserStorage } from '@/lib/browserStorage';
import { WorkspaceIntro } from '@/components/WorkspaceIntro';
import '@/styles/catalog.css';
import '@/styles/skyWorkspace.css';
import '@/styles/midnightWorkspace.css';
import '@/styles/midnightHorses.css';
import '@/styles/midnightRecords.css';
import '@/styles/midnightOperations.css';
import '@/styles/workspaceSystem.css';
import '@/styles/workspaceMoney.css';
import { useEffectiveSubscription } from '@/hooks/useOwnerPreview';

type NavItem = {
  label: string;
  path: string;
  icon: LucideIcon | typeof HorsesIcon;
  badgeKey?: 'docs' | 'transfers' | 'care' | 'expiring';
};
type NavGroup = { heading: string; items: NavItem[] };

// Keep the four primary links identical in the drawer, sidebar and bottom bar.
const ranchItems: NavItem[] = [
  { label: 'Home', path: '/', icon: House },
  { label: 'Horses', path: '/horses', icon: HorsesIcon },
  { label: 'Documents', path: '/documents', icon: FolderOpen, badgeKey: 'docs' },
  { label: 'Buyer Packet', path: '/sale-packets', icon: BriefcaseBusiness },
];

const navGroups: NavGroup[] = [
  { heading: 'Ranch', items: ranchItems },
  {
    heading: 'Operations',
    items: [
      { label: 'Care Tasks', path: '/today', icon: ClipboardList },
      { label: 'Groups', path: '/herd-groups', icon: Users },
      { label: 'Pastures', path: '/pastures', icon: Map },
      { label: 'Health', path: canonicalRoutes.health, icon: Stethoscope, badgeKey: 'care' },
      { label: 'Breeding', path: canonicalRoutes.breeding, icon: Sprout },
      { label: 'Feed & Supplies', path: '/feed', icon: Wheat },
    ],
  },
  {
    heading: 'Selling',
    items: [
      { label: 'Money', path: '/financials', icon: TrendingUp },
      { label: 'Costs', path: '/costs', icon: Calculator },
      { label: 'Buyer follow-up', path: buyerFollowUpPath(), icon: Users },
      { label: 'Ownership', path: '/ownership-chain', icon: ShieldCheck, badgeKey: 'transfers' },
    ],
  },
  {
    heading: 'Records',
    items: [
      { label: 'Expiring soon', path: '/expiring', icon: CalendarClock, badgeKey: 'expiring' },
      { label: 'Equipment', path: canonicalRoutes.equipment, icon: Boxes },
      { label: 'Expenses', path: '/expenses', icon: Coins },
      { label: 'Reports', path: '/reports', icon: Gauge },
    ],
  },
  {
    heading: 'Account',
    items: [
      { label: 'Settings', path: '/settings', icon: SettingsIcon },
      { label: 'Billing', path: billingPath, icon: Rocket },
    ],
  },
];

function WorkspaceLogo({ night, className }: { night: boolean; className?: string }) {
  return (
    <img
      className={className}
      src={import.meta.env.BASE_URL + (night ? 'brand/xbar-night.jpg' : 'brand/xbar-day.jpg')}
      width={762}
      height={232}
      alt="XBAR"
    />
  );
}

let introPlayed = false;

export default function MainLayout() {
  const searchShortcut =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform) ? '⌘K' : 'Ctrl+K';
  const navigate = useNavigate();
  const location = useLocation();
  const [navigationOpen, setNavigationOpen] = useState(false);

  const [night, setNight] = useState(() => readBrowserStorage('xbar-workspace-scheme') !== 'day');
  const [intro, setIntro] = useState(
    () =>
      location.pathname === '/' && !introPlayed && window.matchMedia('(prefers-reduced-motion: no-preference)').matches,
  );
  useEffect(() => {
    if (intro) introPlayed = true;
  }, [intro]);
  const closeIntro = useCallback(() => setIntro(false), []);
  function toggleAppearance() {
    setNight(!night);
    if (!writeBrowserStorage('xbar-workspace-scheme', night ? 'day' : 'night')) {
      pushToast({
        title: 'Appearance changed for this visit',
        message: 'Your browser could not save this preference.',
        tone: 'info',
      });
    }
  }

  const documents = useXbarStore((state) => state.documents);
  const horses = useXbarStore((state) => state.horses);
  const ownershipRecords = useXbarStore((state) => state.ownershipRecords);
  const expenseReceipts = useXbarStore((state) => state.expenseReceipts);
  const workspaceProfile = useXbarStore((state) => state.workspaceProfile);
  const subscription = useEffectiveSubscription();
  const currentRole = useXbarStore((state) => state.currentRole);
  const cloudSession = useCloudStore((state) => state.session);
  const ownerAccess = useOwnerAccess();
  const signOutCloud = useCloudStore((state) => state.signOut);
  const pushToast = useUiStore((state) => state.pushToast);
  const setCommandPaletteOpen = useUiStore((state) => state.setCommandPaletteOpen);
  const openQuickCreate = useUiStore((state) => state.openQuickCreate);

  const pendingReview = useMemo(
    () =>
      documentsForReview(documents, horses).filter((d) => d.state === 'Needs Review' || d.state === 'Matched').length,
    [documents, horses],
  );
  const pendingTransfers = ownershipRecords.filter((r) => r.transferStatus !== 'Clear').length;
  const careBoard = useMemo(
    () => buildCareBoardRows(horses, documents, expenseReceipts),
    [horses, documents, expenseReceipts],
  );
  const careDueCount = careBoard.filter((row) => row.signals.some((s) => s.status === 'due')).length;

  // The nav badge counts every paper expired or under 30 days; the bell adds
  // the ones careDueCount does not already hold.
  const expiryRadar = useMemo(() => buildExpiryRadar(documents, horses), [documents, horses]);
  const expiringCount = expiryRadar.attentionCount;
  const expiringForBell = expiryBellCount(expiryRadar, careBoard);

  const badges: Record<string, number> = {
    docs: pendingReview,
    transfers: pendingTransfers,
    care: careDueCount,
    expiring: expiringCount,
  };
  const notifications = pendingReview + pendingTransfers + careDueCount + expiringForBell;

  const ranchName = workspaceProfile.ranchName || workspaceProfile.businessName || 'Your ranch';
  const planTier = subscription?.tier || 'Starter';
  const accountInitials = (cloudSession?.user?.email ?? currentRole ?? 'XB')
    .replace(/@.*/, '')
    .slice(0, 2)
    .toUpperCase();
  const setupSteps = [
    Boolean(workspaceProfile.ranchName),
    horses.length > 0,
    documents.length > 0,
    Boolean(workspaceProfile.defaultOwnerName),
  ];
  const setupDoneCount = setupSteps.filter(Boolean).length;

  async function handleSignOut() {
    const result = await signOutCloud();
    pushToast({
      title: result.ok ? 'Signed out' : 'Sign-out failed',
      message: result.message,
      tone: result.ok ? 'success' : 'error',
    });
    if (result.ok) navigate('/login', { replace: true });
  }

  const createItems = createActions.map((label) => ({ label, onSelect: () => openQuickCreate({ action: label }) }));

  const renderNavigation = (label: string) => (
    <nav className="xs-nav" aria-label={label}>
      {navGroups.map((group) => (
        <div key={group.heading}>
          <div className="xs-nav__section">{group.heading}</div>
          {group.items.map((item) => {
            const Icon = item.icon;
            const badge = item.badgeKey ? (badges[item.badgeKey] ?? 0) : 0;
            return (
              <NavLink
                key={item.path}
                to={item.path}
                onClick={() => setNavigationOpen(false)}
                end={item.path === '/'}
                className={({ isActive }) => `xs-nav__item${isActive ? ' xs-nav__item--active' : ''}`}
              >
                <Icon width={19} height={19} className="xs-nav__icon" />
                <span className="xs-nav__label">{item.label}</span>
                {badge > 0 ? (
                  <span aria-hidden="true" className="xs-nav__badge">
                    {badge}
                  </span>
                ) : null}
              </NavLink>
            );
          })}
        </div>
      ))}
    </nav>
  );

  return (
    <div className={night ? 'xs-shell catalog xb-night' : 'xs-shell catalog'}>
      {intro && <WorkspaceIntro ranchName={ranchName} onClose={closeIntro} />}
      <a
        className="cat-skip"
        href="#workspace"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById('workspace')?.focus();
        }}
      >
        Skip to content
      </a>
      <div className="xs-sidebar" role="complementary" aria-label="Workspace sidebar">
        <NavLink to="/" className="xs-brand" aria-label="XBAR home">
          <WorkspaceLogo night className="xs-brand__signature" />
        </NavLink>

        {renderNavigation('Primary')}
        <button type="button" className="xs-setupbar" onClick={() => navigate('/getting-started')}>
          <span>Workspace basics</span>
          <span>
            {setupDoneCount} of {setupSteps.length} complete
          </span>
        </button>
        <button className="cat-account" type="button" onClick={() => navigate('/settings')}>
          <span>
            <strong className="xs-ranchcard__name">{ranchName}</strong>
            <small>{planTier} plan</small>
          </span>
          <SettingsIcon size={18} aria-hidden />
        </button>
      </div>

      {/* -------------------------------------------------------------- Main */}
      <div className="xs-main">
        <header className="xs-topbar">
          <div className="xs-topbar__left">
            <Sheet open={navigationOpen} onOpenChange={setNavigationOpen}>
              <SheetTrigger asChild>
                <button type="button" className="xs-iconbtn xs-mobile-menu" aria-label="Open navigation">
                  <Menu size={23} />
                </button>
              </SheetTrigger>
              <SheetContent side="left" className="xs-navigation-sheet catalog">
                <SheetTitle className="sr-only">Ranch navigation</SheetTitle>
                <SheetDescription className="sr-only">Open any area of your ranch workspace.</SheetDescription>
                <WorkspaceLogo night className="xs-brand__signature" />
                {renderNavigation('All sections')}
              </SheetContent>
            </Sheet>
            <NavLink className="xs-mobile-brand" to="/" aria-label="XBAR home">
              {night ? (
                <img
                  src={import.meta.env.BASE_URL + 'brand/xbar-original-lockup-480.png'}
                  alt="XBAR"
                  width="480"
                  height="270"
                />
              ) : (
                <WorkspaceLogo night={false} />
              )}
            </NavLink>
          </div>

          {/* Opens the command palette — real global search across horses,
              documents, buyers, and modules (see InteractionSystem). */}
          <button
            type="button"
            className="xs-search"
            onClick={() => setCommandPaletteOpen(true)}
            aria-label={`Search horses, documents, buyers, and modules ${searchShortcut}`}
            aria-keyshortcuts="Control+K Meta+K"
          >
            <Search size={15} className="xs-search__icon" />
            <span className="xs-search__input xs-search__placeholder">
              Search horses, documents, buyers, and modules
            </span>
            <kbd className="xs-search__kbd">{searchShortcut}</kbd>
          </button>

          <div className="xs-topbar__spacer" />

          <div className="xs-topbar__right">
            <QuickCreateMenu
              items={createItems}
              trigger={(open) => (
                <button type="button" className="cat-btn cat-create" aria-label="Create" onClick={open}>
                  <Plus size={18} />
                  <span>Create</span>
                </button>
              )}
            />

            <button
              type="button"
              className="xs-iconbtn"
              aria-label={notifications > 0 ? 'Notifications · ' + notifications : 'Notifications'}
              onClick={() => navigate('/reminders')}
            >
              <Bell size={17} />
              {notifications > 0 ? <span className="xs-iconbtn__badge">{notifications}</span> : null}
            </button>
            <QuickCreateMenu
              items={[
                ...(ownerAccess === 'allowed'
                  ? [{ label: 'Owner dashboard', onSelect: () => navigate('/owner') }]
                  : []),
                { label: night ? 'Light mode' : 'Dark mode', onSelect: toggleAppearance },
                { label: 'Replay XBAR logo', onSelect: () => setIntro(true) },
                { label: 'Notifications', onSelect: () => navigate('/reminders') },
                { label: 'Settings', onSelect: () => navigate('/settings') },
                { label: 'Workspace basics', onSelect: () => navigate('/getting-started') },
                { label: 'Help & search', onSelect: () => setCommandPaletteOpen(true) },
                { label: 'Billing', onSelect: () => navigate(billingPath) },
                ...(cloudSession
                  ? [{ label: 'Sign out', onSelect: () => void handleSignOut() }]
                  : isSupabaseConfigured()
                    ? [
                        {
                          label: 'Sign in',
                          onSelect: () =>
                            navigate('/login', { state: { from: `${location.pathname}${location.search}` } }),
                        },
                      ]
                    : []),
              ]}
              trigger={(open) => (
                <button
                  type="button"
                  className="xs-avatar"
                  aria-label={accountInitials ? 'Account menu · ' + accountInitials : 'Account menu'}
                  title={cloudSession?.user?.email ?? 'Account'}
                  onClick={open}
                >
                  <span aria-hidden="true">{accountInitials}</span>
                </button>
              )}
            />
          </div>
        </header>

        {/* Keyed on the path so each navigation replays the motion-system page
            entrance (fade + rise) on .xs-page itself — no wrapper div, so the
            page's flex-column/gap still applies to the route's sections.
            Respects prefers-reduced-motion. */}
        <main
          id="workspace"
          data-workspace-view={location.pathname.replace(/\/$/, '')}
          tabIndex={-1}
          key={location.pathname}
          className={
            'xs-page motion-in' +
            (/^\/(?:documents|sale-packets|horses(?:\/[^/]+)?)?\/?$/.test(location.pathname) ? ' cat-work' : '')
          }
        >
          <Outlet />
        </main>

        <GlobalCreateDrawer />

        <nav className="xs-mobilebar" aria-label="Mobile navigation">
          {ranchItems.map(({ label, path, icon: Icon }) => {
            const active = path === '/' ? location.pathname === '/' : location.pathname.startsWith(path);
            return (
              <NavLink
                key={path}
                to={path}
                end={path === '/'}
                className={`xs-mobilebar__btn${active ? ' xs-mobilebar__btn--active' : ''}`}
              >
                <Icon width={21} height={21} />
                {label}
              </NavLink>
            );
          })}
        </nav>
      </div>
    </div>
  );
}
