import { useContext, useEffect, useLayoutEffect, useRef } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import styled from "styled-components";
import { CustomScrollbarDiv } from ".";
import { AuthProvider } from "../context/Auth";
import { IdeMessengerContext } from "../context/IdeMessenger";
import { LocalStorageProvider } from "../context/LocalStorage";
import { useWebviewListener } from "../hooks/useWebviewListener";
import Chat from "../pages/gui";
import { useAppDispatch, useAppSelector } from "../redux/hooks";
import { setCodeToEdit } from "../redux/slices/editState";
import { setShowDialog } from "../redux/slices/uiSlice";
import { enterEdit, exitEdit } from "../redux/thunks/edit";
import { saveCurrentSession } from "../redux/thunks/session";
import { fontSize, isEmbeddedHost, isMetaEquivalentKeyPressed } from "../util";
import { ROUTES } from "../util/navigation";
import { FatalErrorIndicator } from "./config/FatalErrorNotice";
import TextDialog from "./dialogs";
import { useMainEditor } from "./mainInput/TipTapEditor/MainEditorProvider";
import UserNotice from "./UserNotice";

const LayoutTopDiv = styled(CustomScrollbarDiv)`
  height: 100%;
  position: relative;
  overflow-x: hidden;
`;

const GridDiv = styled.div`
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto auto;
  height: 100dvh;
  min-height: 0;
  overflow-x: visible;

  > * {
    min-height: 0;
  }
`;

const Layout = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const dispatch = useAppDispatch();
  const ideMessenger = useContext(IdeMessengerContext);

  const { mainEditor } = useMainEditor();
  const dialogMessage = useAppSelector((state) => state.ui.dialogMessage);

  const showDialog = useAppSelector((state) => state.ui.showDialog);
  const isInEdit = useAppSelector((store) => store.session.isInEdit);
  const isHome =
    location.pathname === ROUTES.HOME ||
    location.pathname === ROUTES.HOME_INDEX;
  const desktopConfig = isEmbeddedHost() && location.pathname === ROUTES.CONFIG;
  const wasDesktopConfig = useRef(false);

  useLayoutEffect(() => {
    if (
      wasDesktopConfig.current &&
      !desktopConfig &&
      location.state !== "workbench"
    ) {
      const channel = new BroadcastChannel(`settings:${window.windowId}`);
      channel.postMessage("back");
      channel.close();
    }
    wasDesktopConfig.current = desktopConfig;
  }, [desktopConfig, location.state]);

  useWebviewListener(
    "newSession",
    async () => {
      navigate(ROUTES.HOME);
      if (isInEdit) {
        await dispatch(exitEdit({}));
      } else {
        await dispatch(
          saveCurrentSession({
            openNewSession: true,
            generateTitle: true,
          }),
        );
      }
    },
    [isInEdit],
  );

  useWebviewListener(
    "navigateTo",
    async (data) => {
      if (data.toggle && location.pathname === data.path) {
        navigate("/");
      } else if (isEmbeddedHost()) {
        navigate(data.path, { state: "workbench", replace: desktopConfig });
      } else {
        navigate(data.path);
      }
    },
    [location, navigate],
  );

  useWebviewListener(
    "focusEdit",
    async () => {
      navigate(ROUTES.HOME);
      await dispatch(enterEdit({ editorContent: mainEditor?.getJSON() }));
      mainEditor?.commands.focus();
    },
    [navigate, mainEditor],
  );

  useWebviewListener(
    "setCodeToEdit",
    async (payload) => {
      dispatch(
        setCodeToEdit({
          codeToEdit: payload,
        }),
      );
    },
    [],
  );

  useWebviewListener(
    "exitEditMode",
    async () => {
      await dispatch(exitEdit({}));
    },
    [],
  );

  useEffect(() => {
    const handleKeyDown = (event: any) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        event.code === "Comma"
      ) {
        event.preventDefault();
        navigate(ROUTES.CONFIG);
        return;
      }
      if (isMetaEquivalentKeyPressed(event) && event.code === "KeyC") {
        const selection = window.getSelection()?.toString();
        if (selection) {
          setTimeout(() => {
            void navigator.clipboard.writeText(selection);
          }, 100);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [navigate]);

  return (
    <LocalStorageProvider>
      <AuthProvider>
        <LayoutTopDiv>
          <div
            style={{
              scrollbarGutter: desktopConfig ? "auto" : "stable both-edges",
              minHeight: "100%",
              height: desktopConfig ? "100%" : undefined,
              display: "grid",
              gridTemplateRows: "minmax(0, 1fr) auto",
            }}
          >
            <TextDialog
              showDialog={showDialog}
              onEnter={() => {
                dispatch(setShowDialog(false));
              }}
              onClose={() => {
                dispatch(setShowDialog(false));
              }}
              message={dialogMessage}
            />

            <GridDiv>
              {isEmbeddedHost() && (isHome || desktopConfig) ? (
                <>
                  <div className={isHome ? "contents" : "hidden"}>
                    <Chat />
                  </div>
                  {desktopConfig && <Outlet />}
                </>
              ) : (
                <Outlet />
              )}
              {/* The fatal error for chat is shown below input */}
              {!isHome && <FatalErrorIndicator />}
              <UserNotice />
            </GridDiv>
          </div>
          <div
            aria-hidden="true"
            style={{ fontSize: fontSize(-4) }}
            id="tooltip-portal-div"
          />
        </LayoutTopDiv>
      </AuthProvider>
    </LocalStorageProvider>
  );
};

export default Layout;
