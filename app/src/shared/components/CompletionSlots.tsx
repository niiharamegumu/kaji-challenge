import { Check } from "lucide-react";
import type { TaskCompletionSlot } from "../../lib/api/operations";
import { userColorStyle } from "../utils/userColor";

type Props = {
  slots: TaskCompletionSlot[];
  className?: string;
  onSlotClick?: (slot: TaskCompletionSlot) => void;
  getSlotActionLabel?: (slot: TaskCompletionSlot) => string;
  disabled?: boolean;
};

export function CompletionSlots({
  slots,
  className,
  onSlotClick,
  getSlotActionLabel,
  disabled = false,
}: Props) {
  if (slots.length === 0) {
    return null;
  }

  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${className ?? ""}`}>
      {slots.map((slot) => {
        const actor = slot.actor;
        const isDone = slot.completed;
        const label = isDone ? (actor?.effectiveName ?? "完了（完了者不明）") : "未完了";
        const title = `${slot.slot}回目: ${label}`;
        const actionLabel = getSlotActionLabel?.(slot);
        const slotContent =
          isDone && actor ? (
            (Array.from(actor.effectiveName.trim())[0] ?? "?")
          ) : isDone || onSlotClick ? (
            <Check
              size={12}
              aria-hidden="true"
              data-testid={isDone ? undefined : "completion-slot-empty-check"}
            />
          ) : null;
        const slotClassName = `inline-flex h-5 w-5 text-[10px] items-center justify-center rounded-full border font-semibold leading-none ${
          isDone
            ? "border-transparent"
            : onSlotClick
              ? "border-[color:var(--color-matcha-400)] bg-surface text-[color:var(--color-matcha-700)] hover:bg-[color:var(--color-matcha-50)]"
              : "border-line-strong bg-surface-muted text-muted"
        }`;
        const slotStyle = isDone ? userColorStyle(actor?.colorHex) : undefined;

        return onSlotClick == null ? (
          <span
            key={`slot-${slot.slot}`}
            role="img"
            title={title}
            aria-label={title}
            className={slotClassName}
            style={slotStyle}
          >
            {slotContent}
          </span>
        ) : (
          <button
            key={`slot-${slot.slot}`}
            type="button"
            title={actionLabel == null ? title : `${title}: ${actionLabel}`}
            aria-label={actionLabel == null ? title : `${title}: ${actionLabel}`}
            aria-disabled={disabled}
            className={`${slotClassName} cursor-pointer transition-opacity hover:opacity-80`}
            style={slotStyle}
            onClick={() => {
              if (!disabled) onSlotClick(slot);
            }}
          >
            {slotContent}
          </button>
        );
      })}
    </div>
  );
}
