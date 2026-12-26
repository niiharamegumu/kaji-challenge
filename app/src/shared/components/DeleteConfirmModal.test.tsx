import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { DeleteConfirmModal } from "./DeleteConfirmModal";

afterEach(cleanup);

it("offers deletion and cancellation for the selected task", async () => {
  const onCancel = vi.fn();
  const onConfirm = vi.fn();
  render(
    <DeleteConfirmModal
      isOpen
      title="タスクを削除しますか？"
      message="この操作は取り消せません。"
      onCancel={onCancel}
      onConfirm={onConfirm}
    />,
  );
  const user = userEvent.setup();
  const dialog = screen.getByRole("dialog", { name: "タスクを削除しますか？" });
  expect(dialog).toHaveTextContent("この操作は取り消せません。");
  await user.click(within(dialog).getByRole("button", { name: "キャンセル" }));
  await user.click(within(dialog).getByRole("button", { name: "削除する" }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onConfirm).toHaveBeenCalledTimes(1);
});

it("only shows the current deletion target while open", () => {
  const props = {
    title: "タスクを削除しますか？",
    message: "「掃除」を削除します。",
    onCancel: vi.fn(),
    onConfirm: vi.fn(),
  };
  const { rerender } = render(<DeleteConfirmModal {...props} isOpen />);
  expect(screen.getByRole("dialog")).toHaveTextContent("掃除");
  rerender(<DeleteConfirmModal {...props} isOpen={false} />);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  rerender(<DeleteConfirmModal {...props} isOpen message="「洗濯」を削除します。" />);
  expect(screen.getByRole("dialog")).toHaveTextContent("洗濯");
  expect(screen.queryByText(/掃除/)).not.toBeInTheDocument();
});
