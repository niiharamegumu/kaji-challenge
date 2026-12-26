import { useState, useEffect } from "react";
import { Check, Copy, RefreshCw } from "lucide-react";

import type { TeamMember } from "../../../lib/api/operations";
import { InfoHelp } from "../../../shared/components/InfoHelp";
import { resolveUserColor, userColorStyle } from "../../../shared/utils/userColor";
import {
  COPY_FEEDBACK_TIMEOUT_MS,
  NICKNAME_MAX_LENGTH,
  TEAM_NAME_MAX_LENGTH,
} from "../constants/invite";
import type { InviteState } from "../model/invite";
import { formatDateTime } from "./settingsUtils";

const SETTINGS_PRIMARY_BUTTON_CLASS_NAME =
  "min-h-11 cursor-pointer rounded-lg bg-action px-4 py-2 text-sm whitespace-nowrap text-on-action transition-colors duration-200 hover:bg-action-hover disabled:cursor-not-allowed disabled:opacity-60";

type TeamNameSectionProps = {
  teamName: string;
  teamNameError: string;
  isSavingTeamName: boolean;
  onTeamNameChange: (value: string) => void;
  onSaveTeamName: () => void;
};

export function TeamNameSection({
  teamName,
  teamNameError,
  isSavingTeamName,
  onTeamNameChange,
  onSaveTeamName,
}: TeamNameSectionProps) {
  return (
    <section className="space-y-2">
      <div className="flex items-center gap-1">
        <h3 className="text-sm font-semibold text-heading">チーム名</h3>
        <InfoHelp label="チーム名の説明">
          チーム全体に表示する名前を{TEAM_NAME_MAX_LENGTH}文字以内で入力します。
        </InfoHelp>
      </div>
      <div>
        <label className="sr-only" htmlFor="team-name">
          チーム名
        </label>
        <div className="mt-2 flex items-center gap-2">
          <input
            id="team-name"
            className="min-h-11 min-w-0 flex-1 rounded-lg border border-line-strong bg-surface px-3 py-2 text-heading"
            value={teamName}
            onChange={(event) => onTeamNameChange(event.target.value)}
            placeholder="チーム名"
            disabled={isSavingTeamName}
          />
          <button
            type="button"
            className={SETTINGS_PRIMARY_BUTTON_CLASS_NAME}
            onClick={onSaveTeamName}
            disabled={isSavingTeamName || teamNameError.length > 0}
          >
            保存
          </button>
        </div>
        {teamNameError && <p className="mt-1 text-xs text-danger">{teamNameError}</p>}
      </div>
    </section>
  );
}

type TeamMembersSectionProps = {
  members: TeamMember[];
};

export function TeamMembersSection({ members }: TeamMembersSectionProps) {
  return (
    <section className="space-y-3">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-heading">
        チームメンバー
        <span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs font-normal text-secondary">
          {members.length}人
        </span>
      </h3>
      <ul className="space-y-2">
        {members.map((member) => (
          <li
            key={member.userId}
            className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-2 rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm"
          >
            <span className="rounded bg-surface px-2 py-0.5 text-center text-xs text-secondary">
              {member.role === "owner" ? "管理者" : "メンバー"}
            </span>
            <span
              className="min-w-0 max-w-full justify-self-start rounded px-2 py-0.5 font-medium wrap-anywhere"
              style={userColorStyle(member.colorHex)}
            >
              {member.effectiveName}
            </span>
          </li>
        ))}
        {members.length === 0 && (
          <li className="rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm text-muted">
            メンバー情報がありません
          </li>
        )}
      </ul>
    </section>
  );
}

export function LeaveTeamSection({
  isLeavingTeam,
  onLeaveTeam,
}: {
  isLeavingTeam: boolean;
  onLeaveTeam: () => void;
}) {
  return (
    <div className="rounded-lg border border-danger-line bg-danger-soft/70 p-3">
      <div className="flex items-center gap-1">
        <button
          type="button"
          className="min-h-11 w-full cursor-pointer rounded-lg border border-danger-line px-4 py-2 text-sm text-danger transition-colors duration-200 hover:bg-danger-hover disabled:cursor-not-allowed disabled:opacity-60 xl:w-auto xl:shrink-0"
          onClick={onLeaveTeam}
          disabled={isLeavingTeam}
        >
          {isLeavingTeam ? "処理中..." : "離脱して新しいチームを作成"}
        </button>
        <InfoHelp label="チーム離脱の説明">
          現在のチームから離脱し、新しいチームを作成します。
        </InfoHelp>
      </div>
    </div>
  );
}

type InviteCodeIssueSectionProps = {
  invite: InviteState | null;
  isCreatingInvite: boolean;
  onCreateInvite: () => void;
};

export function InviteCodeIssueSection({
  invite,
  isCreatingInvite,
  onCreateInvite,
}: InviteCodeIssueSectionProps) {
  const [copied, setCopied] = useState(false);
  const [currentTime, setCurrentTime] = useState(() => Date.now());
  const inviteExpiresAt = invite == null ? null : new Date(invite.expiresAt).getTime();

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = window.setTimeout(() => {
      setCopied(false);
    }, COPY_FEEDBACK_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (inviteExpiresAt == null || inviteExpiresAt <= currentTime) {
      return;
    }
    const timer = window.setTimeout(
      () => {
        setCurrentTime(Date.now());
      },
      Math.min(2_147_483_647, Math.max(0, inviteExpiresAt - Date.now())),
    );
    return () => window.clearTimeout(timer);
  }, [inviteExpiresAt, currentTime]);

  const inviteExpired = inviteExpiresAt != null && inviteExpiresAt <= currentTime;

  const handleCopyInviteCode = async () => {
    if (!invite?.code) {
      return;
    }

    try {
      await navigator.clipboard.writeText(invite.code);
      setCopied(true);
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = invite.code;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      const success = document.execCommand("copy");
      document.body.removeChild(textarea);
      if (success) {
        setCopied(true);
      }
    }
  };

  return (
    <section className="space-y-3">
      <div className="flex items-center gap-1">
        <h3 className="text-sm font-semibold text-heading">招待コード</h3>
        <InfoHelp label="招待コードの使い方">
          コードを発行して、チームに招待したい人に共有します。
        </InfoHelp>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-sm text-ink">
        <span>コード:</span>
        <code className="min-w-0 rounded bg-surface-muted px-2.5 py-2 font-mono text-sm tracking-wider break-all">
          {invite?.code ?? "未発行"}
        </code>
        <button
          type="button"
          className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-line text-secondary transition-colors duration-200 hover:bg-surface-muted hover:text-ink disabled:cursor-not-allowed disabled:opacity-60"
          onClick={handleCopyInviteCode}
          disabled={!invite?.code}
          aria-label={copied ? "招待コードをコピー済み" : "招待コードをコピー"}
          title={copied ? "コピー済み" : "コピー"}
        >
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        </button>
        <button
          type="button"
          className="flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-lg border border-line px-3 text-xs text-secondary transition-colors duration-200 hover:bg-surface-muted hover:text-ink disabled:cursor-not-allowed disabled:opacity-60"
          onClick={onCreateInvite}
          disabled={isCreatingInvite}
          aria-label={isCreatingInvite ? "招待コードを発行中" : "招待コードを発行"}
          title={isCreatingInvite ? "発行中..." : "招待コード発行"}
        >
          <RefreshCw
            size={14}
            aria-hidden="true"
            className={isCreatingInvite ? "animate-spin" : undefined}
          />
          {isCreatingInvite ? "発行中…" : invite ? "再発行" : "コードを発行"}
        </button>
      </div>
      <p className="text-sm text-secondary">
        有効期限: {invite?.expiresAt ? formatDateTime(invite.expiresAt) : "-"}
      </p>
      {inviteExpired && (
        <p className="text-sm text-danger">この招待コードは期限切れです。再発行してください。</p>
      )}
    </section>
  );
}

type JoinTeamSectionProps = {
  joinCode: string;
  isJoiningTeam: boolean;
  onJoinCodeChange: (value: string) => void;
  onJoinTeam: () => void;
};

export function JoinTeamSection({
  joinCode,
  isJoiningTeam,
  onJoinCodeChange,
  onJoinTeam,
}: JoinTeamSectionProps) {
  return (
    <section className="space-y-2">
      <div className="flex items-center gap-1">
        <h3 className="text-sm font-semibold text-heading">チーム参加</h3>
        <InfoHelp label="チーム参加の説明">
          招待コードで参加すると、現在のチームから招待先のチームに移動します。
        </InfoHelp>
      </div>
      <label className="sr-only" htmlFor="join-code">
        招待コード
      </label>
      <div>
        <div className="mt-2 flex items-center gap-2">
          <input
            id="join-code"
            className="min-h-11 min-w-0 flex-1 rounded-lg border border-line-strong bg-surface px-3 py-2 text-heading"
            value={joinCode}
            onChange={(event) => onJoinCodeChange(event.target.value)}
            placeholder="招待コード入力"
            disabled={isJoiningTeam}
          />
          <button
            type="button"
            className={`flex items-center justify-center ${SETTINGS_PRIMARY_BUTTON_CLASS_NAME}`}
            onClick={onJoinTeam}
            disabled={isJoiningTeam || joinCode.trim().length === 0}
          >
            <span>{isJoiningTeam ? "参加中..." : "参加"}</span>
          </button>
        </div>
      </div>
    </section>
  );
}

type AccountSettingsSectionProps = {
  nickname: string;
  colorHex: string;
  nicknameError: string;
  colorHexError: string;
  isSavingNickname: boolean;
  isSavingColor: boolean;
  onNicknameChange: (value: string) => void;
  onColorHexChange: (value: string) => void;
  onSaveNickname: () => void;
  onSaveColor: () => void;
};

export function AccountSettingsSection({
  nickname,
  colorHex,
  nicknameError,
  colorHexError,
  isSavingNickname,
  isSavingColor,
  onNicknameChange,
  onColorHexChange,
  onSaveNickname,
  onSaveColor,
}: AccountSettingsSectionProps) {
  return (
    <section className="space-y-6">
      <div className="flex items-center gap-3 rounded-xl bg-surface-subtle p-4">
        <span
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-base font-semibold"
          aria-hidden="true"
          style={userColorStyle(colorHex)}
        >
          {Array.from(nickname.trim())[0] || "あ"}
        </span>
        <div className="min-w-0">
          <p className="text-xs text-muted">表示イメージ</p>
          <p className="mt-0.5 truncate text-sm font-semibold text-heading">
            {nickname.trim() || "あなたの名前"}
          </p>
        </div>
      </div>
      <div>
        <div className="flex items-center gap-1">
          <h3 className="text-sm font-semibold text-heading">ニックネーム</h3>
          <InfoHelp label="ニックネームの説明">
            チームに表示する名前を{NICKNAME_MAX_LENGTH}
            文字以内で入力します。空欄で保存すると、アカウントの名前を使用します。
          </InfoHelp>
        </div>
        <label className="sr-only" htmlFor="nickname">
          ニックネーム
        </label>
        <div className="mt-2 flex w-full items-center gap-2">
          <input
            id="nickname"
            className="min-h-11 min-w-0 flex-1 rounded-lg border border-line-strong bg-surface px-3 py-2 text-heading"
            value={nickname}
            onChange={(event) => onNicknameChange(event.target.value)}
            placeholder="チームで使う名前"
            disabled={isSavingNickname}
          />
          <button
            type="button"
            className={`flex items-center justify-center ${SETTINGS_PRIMARY_BUTTON_CLASS_NAME}`}
            onClick={onSaveNickname}
            disabled={isSavingNickname || nicknameError.length > 0}
          >
            <span>保存</span>
          </button>
        </div>
        {nicknameError && <p className="mt-1 text-xs text-danger">{nicknameError}</p>}
      </div>
      <div>
        <div className="flex items-center gap-1">
          <h3 className="text-sm font-semibold text-heading">表示カラー</h3>
          <InfoHelp label="表示カラーの説明">
            家事の担当者や完了した人の目印になります。色を選ぶか、#RRGGBB
            形式で入力してください。空欄で保存すると既定色に戻ります。
          </InfoHelp>
        </div>
        <label className="sr-only" htmlFor="color-hex">
          表示カラー
        </label>
        <div className="mt-2 flex w-full items-center gap-2">
          <input
            id="color-picker"
            type="color"
            aria-label="表示カラーを選択"
            className="h-11 w-11 shrink-0 cursor-pointer rounded-lg border border-line-strong bg-surface p-1"
            value={resolveUserColor(colorHex)}
            onChange={(event) => onColorHexChange(event.target.value)}
            disabled={isSavingColor}
          />
          <input
            id="color-hex"
            className="min-h-11 min-w-0 flex-1 rounded-lg border border-line-strong bg-surface px-3 py-2 font-mono text-heading"
            value={colorHex}
            onChange={(event) => onColorHexChange(event.target.value)}
            placeholder="#RRGGBB"
            disabled={isSavingColor}
          />
          <button
            type="button"
            className={`flex items-center justify-center ${SETTINGS_PRIMARY_BUTTON_CLASS_NAME}`}
            onClick={onSaveColor}
            disabled={isSavingColor || colorHexError.length > 0}
          >
            <span>保存</span>
          </button>
        </div>
        {colorHexError && <p className="mt-1 text-xs text-danger">{colorHexError}</p>}
      </div>
    </section>
  );
}
