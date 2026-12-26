import { Check } from "lucide-react";
import type { TaskCompletionSlot } from "../../lib/api/operations";
import { userColorStyle } from "../utils/userColor";

const fallbackLabel = "不明";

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
        const isDone = actor != null;
        const title = isDone
          ? `${slot.slot}回目: ${actor.effectiveName}`
          : `${slot.slot}回目: 未完了`;
        const actionLabel = getSlotActionLabel?.(slot);
        const slotContent = (
          <>
            {isDone ? (
              (Array.from(actor.effectiveName.trim())[0] ?? "?")
            ) : onSlotClick ? (
              <Check size={12} aria-hidden="true" data-testid="completion-slot-empty-check" />
            ) : (
              ""
            )}
            <span className="sr-only">{isDone ? actor.effectiveName : fallbackLabel}</span>
          </>
        );
        const slotClassName = `inline-flex h-5 w-5 text-[10px] items-center justify-center rounded-full border font-semibold leading-none ${
          isDone
            ? "border-transparent"
            : onSlotClick
              ? "border-[color:var(--color-matcha-400)] bg-surface text-[color:var(--color-matcha-700)] hover:bg-[color:var(--color-matcha-50)]"
              : "border-line-strong bg-surface-muted text-muted"
        }`;
        const slotStyle = isDone ? userColorStyle(actor.colorHex) : undefined;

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
