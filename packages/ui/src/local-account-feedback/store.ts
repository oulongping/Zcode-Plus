import { create } from "zustand";
import type { LocalAccountFeedbackNotification } from "./contract.js";

/**
 * 「我的反馈」UI 状态：只保存服务端未读事件的展示投影。
 *
 * 事实源是服务端 feedback_status_events；轮询写入这里用于角标，打开列表并确认已读后清空。
 */
interface LocalAccountFeedbackUiState {
  dialogOpen: boolean;
  unreadNotifications: LocalAccountFeedbackNotification[];
  /** 打开列表确认已读的时间；用于丢弃之前发起、之后才返回的轮询结果。 */
  clearedAt: number;
  setUnreadNotifications: (items: LocalAccountFeedbackNotification[]) => void;
  clearUnreadNotifications: () => void;
  openDialog: () => void;
  closeDialog: () => void;
}

export const useLocalAccountFeedbackUiStore = create<LocalAccountFeedbackUiState>((set) => ({
  dialogOpen: false,
  unreadNotifications: [],
  clearedAt: 0,
  setUnreadNotifications: (items) => set({ unreadNotifications: [...items] }),
  clearUnreadNotifications: () => set({ unreadNotifications: [], clearedAt: Date.now() }),
  openDialog: () => set({ dialogOpen: true }),
  closeDialog: () => set({ dialogOpen: false }),
}));

/** 帮助菜单入口调用；不依赖组件上下文。 */
export function openLocalAccountFeedbackCenter(): void {
  useLocalAccountFeedbackUiStore.getState().openDialog();
}

export function useLocalAccountFeedbackUnreadCount(): number {
  return useLocalAccountFeedbackUiStore((state) => state.unreadNotifications.length);
}
