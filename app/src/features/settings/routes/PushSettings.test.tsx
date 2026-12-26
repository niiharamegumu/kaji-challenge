import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "../../../test/render";
import { appQueryClient } from "../../../shared/query/queryClient";
import { SettingsPage } from "./SettingsPage";

const mockGetTeamCurrentMembers = vi.fn();
const mockGetTeamCurrentInvite = vi.fn();
const mockGetPushSubscriptionsMe = vi.fn();
const mockPostPushSubscription = vi.fn();
const mockOutletContext = vi.fn();
const mockWaitForPWARegistration = vi.fn();
const mockServiceWorkerAddEventListener = vi.fn();
const mockServiceWorkerRemoveEventListener = vi.fn();

function createNotificationMock(
  permission: "default" | "granted",
): Pick<typeof Notification, "permission" | "requestPermission"> {
  return {
    permission,
    requestPermission: vi.fn().mockResolvedValue(permission),
  };
}

vi.mock("../../../app/pwa-register", async () => {
  const actual = await vi.importActual<object>("../../../app/pwa-register");
  return {
    ...actual,
    waitForPWARegistration: () => mockWaitForPWARegistration(),
  };
});

vi.mock("../../../shared/router/navigation", async () => {
  const actual = await vi.importActual<object>("../../../shared/router/navigation");
  return {
    ...actual,
    useOutletContext: () => mockOutletContext(),
  };
});

vi.mock("../../../lib/api/operations", async () => {
  const actual = await vi.importActual<object>("../../../lib/api/operations");
  return {
    ...actual,
    getTeamCurrentMembers: (...args: unknown[]) => mockGetTeamCurrentMembers(...args),
    getTeamCurrentInvite: (...args: unknown[]) => mockGetTeamCurrentInvite(...args),
    getPushSubscriptionsMe: (...args: unknown[]) => mockGetPushSubscriptionsMe(...args),
    postPushSubscription: (...args: unknown[]) => mockPostPushSubscription(...args),
  };
});

describe("PushSettings", () => {
  beforeEach(() => {
    appQueryClient.clear();
    mockGetTeamCurrentMembers.mockReset();
    mockGetTeamCurrentInvite.mockReset();
    mockGetPushSubscriptionsMe.mockReset();
    mockPostPushSubscription.mockReset();
    mockWaitForPWARegistration.mockReset();
    mockServiceWorkerAddEventListener.mockReset();
    mockServiceWorkerRemoveEventListener.mockReset();

    mockGetTeamCurrentMembers.mockResolvedValue({ data: { items: [] } });
    mockGetTeamCurrentInvite.mockResolvedValue({ data: null });
    mockGetPushSubscriptionsMe.mockResolvedValue({
      data: { items: [], vapidPublicKey: "BElfakeKey" },
    });

    mockPostPushSubscription.mockResolvedValue({ data: {} });
    mockOutletContext.mockReturnValue({
      currentUserId: "u1",
      currentTeamId: "team-1",
      currentTeamName: "Team A",
      displayName: "Owner",
    });
    vi.stubGlobal("Notification", createNotificationMock("default"));
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockReturnValue({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    });
    Object.defineProperty(window, "PushManager", {
      writable: true,
      value: class PushManagerMock {},
    });
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        addEventListener: mockServiceWorkerAddEventListener,
        removeEventListener: mockServiceWorkerRemoveEventListener,
      },
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("cancels the push subscriptions read when the settings screen leaves", async () => {
    mockGetPushSubscriptionsMe.mockReturnValue(new Promise(() => {}));
    const view = renderWithProviders(<SettingsPage />);
    expect(mockGetPushSubscriptionsMe).not.toHaveBeenCalled();
    await userEvent.setup().click(await screen.findByRole("button", { name: /^通知/ }));
    await waitFor(() => expect(mockGetPushSubscriptionsMe).toHaveBeenCalledOnce());
    const signal: AbortSignal = mockGetPushSubscriptionsMe.mock.calls[0][0].signal;
    expect(signal.aborted).toBe(false);
    view.unmount();
    expect(signal.aborted).toBe(true);
  });

  it("does not sync browser subscription automatically on render", async () => {
    const encoder = new TextEncoder();
    vi.stubGlobal("Notification", createNotificationMock("granted"));
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockReturnValue({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    });
    mockWaitForPWARegistration.mockResolvedValue({
      pushManager: {
        getSubscription: vi.fn().mockResolvedValue({
          endpoint: "https://example.com/push/sub-1",
          getKey: vi.fn((name: string) => {
            if (name === "p256dh") {
              return encoder.encode("hello").buffer;
            }
            if (name === "auth") {
              return encoder.encode("world").buffer;
            }
            return null;
          }),
        }),
      },
    });

    renderWithProviders(<SettingsPage />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "設定" })).toBeInTheDocument();
    });
    await userEvent.setup().click(await screen.findByRole("button", { name: /^通知/ }));
    await waitFor(() => expect(mockGetPushSubscriptionsMe).toHaveBeenCalledOnce());
    expect(mockPostPushSubscription).not.toHaveBeenCalled();
  });

  it("does not sync browser subscription outside standalone pwa", async () => {
    const encoder = new TextEncoder();
    vi.stubGlobal("Notification", createNotificationMock("granted"));
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockReturnValue({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    });
    mockWaitForPWARegistration.mockResolvedValue({
      pushManager: {
        getSubscription: vi.fn().mockResolvedValue({
          endpoint: "https://example.com/push/sub-standalone",
          getKey: vi.fn((name: string) => {
            if (name === "p256dh") {
              return encoder.encode("hello").buffer;
            }
            if (name === "auth") {
              return encoder.encode("world").buffer;
            }
            return null;
          }),
        }),
      },
    });

    renderWithProviders(<SettingsPage />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "設定" })).toBeInTheDocument();
    });
    await userEvent.setup().click(await screen.findByRole("button", { name: /^通知/ }));
    await waitFor(() => expect(mockGetPushSubscriptionsMe).toHaveBeenCalledOnce());
    expect(mockPostPushSubscription).not.toHaveBeenCalled();
  });

  it("sends notification test with a unique tag", async () => {
    const user = userEvent.setup();
    const showNotification = vi.fn().mockResolvedValue(undefined);

    vi.stubGlobal("Notification", createNotificationMock("granted"));
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockReturnValue({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    });
    mockWaitForPWARegistration.mockResolvedValue({
      active: null,
      installing: null,
      pushManager: {
        getSubscription: vi.fn().mockResolvedValue(null),
      },
      scope: "https://kaji.megumu.me/",
      showNotification,
      waiting: null,
    });

    renderWithProviders(<SettingsPage />);

    await user.click(await screen.findByRole("button", { name: /^通知/ }));
    await user.click(await screen.findByRole("button", { name: "プッシュ通知をテスト" }));

    await waitFor(() => {
      expect(showNotification).toHaveBeenCalledTimes(1);
    });
    expect(showNotification).toHaveBeenCalledWith(
      "家事チャレンジ",
      expect.objectContaining({
        body: "プッシュ通知テストです。表示できれば OS 側の通知機能は正常です。",
        badge: "/icons/pwa-64x64.png",
        data: {
          slotKind: "local_test",
          teamId: "",
          url: "/",
        },
        icon: "/icons/pwa-192x192.png",
        renotify: true,
        tag: expect.stringMatching(/^kaji-challenge-local-test:\d+$/),
        timestamp: expect.any(Number),
      }),
    );
  });
});
