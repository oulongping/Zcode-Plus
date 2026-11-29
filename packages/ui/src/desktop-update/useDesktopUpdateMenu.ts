import { usePlatform } from "@/hooks/usePlatform.js";
import { runDesktopUpdatePrimaryAction } from "./desktopUpdateAction.js";
import { useDesktopUpdateState } from "./useDesktopUpdateState.js";
import {
  getUpdateMenuLabelId,
  getUpdateMenuLabelValues,
  shouldShowDesktopUpdateEntry,
} from "./desktopUpdateMenu.js";

export function useDesktopUpdateMenu(isDesktop: boolean) {
  const platform = usePlatform();
  const visible = isDesktop && shouldShowDesktopUpdateEntry();
  const state = useDesktopUpdateState(visible);

  return {
    visible,
    disabled: state?.enabled === false,
    labelId: getUpdateMenuLabelId(state),
    labelValues: getUpdateMenuLabelValues(state),
    checkForUpdates: () => {
      void runDesktopUpdatePrimaryAction(platform, state);
    },
  };
}
