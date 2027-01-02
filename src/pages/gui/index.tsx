import { lazy, Suspense } from "react";

const History = lazy(() =>
  import("../../components/History").then((module) => ({
    default: module.History,
  })),
);
import { useAppSelector } from "../../redux/hooks";
import { isEmbeddedHost } from "../../util";
import { Chat } from "./Chat";

export default function GUI() {
  const isHistoryOpen = useAppSelector((state) => state.ui.isHistoryOpen);
  return (
    <div className="flex min-h-0 w-screen flex-row overflow-x-hidden">
      <aside
        data-testid="history-panel"
        className={`no-scrollbar min-h-0 w-96 max-w-[50%] overflow-y-auto border-0 border-r border-solid border-vsc-input-border ${isHistoryOpen ? "flex" : isEmbeddedHost() ? "hidden" : "hidden 4xl:flex"}`}
      >
        <Suspense fallback={null}>
          <History />
        </Suspense>
      </aside>
      <main
        data-testid="chat-main"
        className="no-scrollbar flex min-h-0 min-w-0 flex-1 flex-col"
      >
        {!isEmbeddedHost() && <h1 className="sr-only">Chat</h1>}
        <Chat />
      </main>
    </div>
  );
}
