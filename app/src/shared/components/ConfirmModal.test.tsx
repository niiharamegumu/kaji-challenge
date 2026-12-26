import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { ConfirmModal } from "./ConfirmModal";

afterEach(cleanup);

it("focuses cancel, confirms and closes the dialog", async () => {
  const onCancel = vi.fn();
  const onConfirm = vi.fn();
  const props = {
    isOpen: true,
    title: "月を締めますか？",
    message: "この月の集計を確定します。",
    confirmLabel: "締める",
    onCancel,
    onConfirm,
  };
  const { rerender } = render(<ConfirmModal {...props} />);
  const user = userEvent.setup();
  const dialog = screen.getByRole("dialog", { name: props.title });
  expect(dialog).toHaveTextContent(props.message);
  const cancel = within(dialog).getByRole("button", { name: "キャンセル" });
  expect(cancel).toHaveFocus();
  await user.click(cancel);
  await user.click(within(dialog).getByRole("button", { name: "締める" }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onConfirm).toHaveBeenCalledTimes(1);
  rerender(<ConfirmModal {...props} isOpen={false} />);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("cancels with Escape or the backdrop without confirming", async () => {
  const onCancel = vi.fn();
  const onConfirm = vi.fn();
  render(
    <ConfirmModal
      isOpen
      title="リマインダーを削除しますか"
      message="この操作は取り消せません。"
      confirmLabel="削除する"
      onCancel={onCancel}
      onConfirm={onConfirm}
    />,
  );
  const user = userEvent.setup();
  await user.keyboard("{Escape}");
  expect(onCancel).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "確認ダイアログを閉じる" }));
  expect(onCancel).toHaveBeenCalledTimes(2);
  expect(onConfirm).not.toHaveBeenCalled();
});
