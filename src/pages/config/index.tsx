import React, { useLayoutEffect, useRef } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import Alert from "../../components/gui/Alert";
import { Divider } from "../../components/ui/Divider";
import { TabGroup } from "../../components/ui/TabGroup";
import { useNavigationListener } from "../../hooks/useNavigationListener";
import { isDesktopShell } from "../../util";
import { bottomTabSections, getAllTabs, topTabSections } from "./configTabs";
import { DeprecationBanner } from "../../components/DeprecationBanner";
import { AccountDropdown } from "./features/account/AccountDropdown";

function ConfigPage() {
  useNavigationListener();
  const navigate = useNavigate();
  const location = useLocation();
  const content = useRef<HTMLElement>(null);
  const [searchParams] = useSearchParams();
  const allTabs = getAllTabs();
  const requestedTab = searchParams.get("tab");
  const activeTab = allTabs.some((tab) => tab.id === requestedTab)
    ? requestedTab!
    : "settings";
  const section = allTabs.find((tab) => tab.id === activeTab);

  useLayoutEffect(() => {
    if (!isDesktopShell()) return;
    const channel = new BroadcastChannel(`settings:${window.windowId}`);
    const fromWorkbench = location.state === "workbench";
    channel.postMessage({ tab: activeTab, fromWorkbench });
    if (!fromWorkbench) content.current?.focus();
    channel.onmessage = ({ data }) => {
      if (data === "content") {
        content.current?.focus();
      } else if (data === "dismiss") {
        navigate("/", { replace: true, state: "workbench" });
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (
        event.target instanceof Element &&
        event.target.closest('[role="dialog"], dialog[open]')
      )
        return;
      if (event.key === "Escape") {
        navigate("/");
      } else if (
        event.key === "Tab" &&
        event.shiftKey &&
        event.target === content.current
      ) {
        event.preventDefault();
        channel.postMessage("navigation");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      channel.close();
    };
  }, [activeTab, location.state, navigate]);

  const handleTabClick = (tabId: string) => {
    if (tabId === "back") {
      navigate("/");
    } else {
      navigate(`/config?tab=${tabId}`);
    }
  };

  if (isDesktopShell()) {
    return (
      <main
        key={activeTab}
        ref={content}
        data-config-tab={activeTab}
        aria-label={section?.label}
        tabIndex={0}
        className="thin-scrollbar box-border h-full max-h-full min-h-0 min-w-0 touch-pan-y overflow-auto overscroll-contain bg-background px-6 pb-6 pt-6 [overflow-wrap:anywhere] [scrollbar-gutter:stable] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-foreground"
      >
        <DeprecationBanner dismissable={true} />
        {section?.component}
      </main>
    );
  }

  return (
    <div className="flex h-full flex-row overflow-hidden">
      {/* Vertical Sidebar - full height */}
      <nav aria-label="Settings" className="flex w-12 flex-shrink-0 flex-col border-0 bg-chrome md:w-[220px]">
        <div className="flex flex-1 flex-col overflow-y-auto border-b-0 border-l-0 border-r border-t-0 border-solid border-r-border p-2 text-xs">
          {topTabSections.map((section) => (
            <React.Fragment key={section.id}>
              <TabGroup
                tabs={section.tabs}
                activeTab={activeTab}
                onTabClick={handleTabClick}
                showTopDivider={section.showTopDivider}
                showBottomDivider={section.showBottomDivider}
                className={section.className}
              />
            </React.Fragment>
          ))}

          <div className="flex-1" />

          {bottomTabSections.map((section) => (
            <TabGroup
              key={section.id}
              tabs={section.tabs}
              activeTab={activeTab}
              onTabClick={handleTabClick}
              showTopDivider={section.showTopDivider}
              showBottomDivider={section.showBottomDivider}
              className={section.className}
            />
          ))}

          <Divider />

          <AccountDropdown />
        </div>
      </nav>

      {/* Main content area */}
      <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <h1 className="sr-only">Settings</h1>
        {/* Alert for small screens (sm and below) */}
        <div className="block px-4 py-4 sm:hidden">
          <Alert type="warning" className="max-w-md">
            <div className="flex flex-col">
              <div className="font-medium">Screen width too small</div>
              <div className="mt-1 text-sm text-description">
                To view settings, please expand the sidebar by dragging the
                left/right border
              </div>
            </div>
          </Alert>
        </div>

        {/* Tab Content for larger screens (md and above) */}
        <div className="thin-scrollbar relative hidden min-h-0 flex-1 touch-pan-y overflow-y-auto overscroll-contain sm:block" tabIndex={0}>
          <DeprecationBanner dismissable={true} />
          <div className="space-y-6 bg-background px-6 py-6">{section?.component}</div>
        </div>
      </main>
    </div>
  );
}

export default ConfigPage;
