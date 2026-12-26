import { type ReactNode, useState } from "react";

import type { TeamMember } from "../../../lib/api/operations";
import { PushNotificationsSection } from "../../push";
import {
  AccountSettingsSection,
  JoinTeamSection,
  LeaveTeamSection,
  TeamMembersSection,
  TeamNameSection,
} from "./SettingsSections";
import { getColorHexError, getNicknameError, getTeamNameError } from "./settingsUtils";
import { ThemeSettings } from "./ThemeSettings";
import { AppUpdateSettings } from "./AppUpdateSettings";
import {
  SETTINGS_CATEGORIES,
  SettingsNavigation,
  type SettingsCategory,
} from "./SettingsNavigation";

type Props = {
  identityKey: string;
  invitePanel: ReactNode;
  joinCode: string;
  members: TeamMember[];
  nickname: string;
  colorHex: string;
  teamName: string;
  isJoiningTeam: boolean;
  isLeavingTeam: boolean;
  isSavingNickname: boolean;
  isSavingColor: boolean;
  isSavingTeamName: boolean;
  onJoinCodeChange: (value: string) => void;
  onNicknameChange: (value: string) => void;
  onColorHexChange: (value: string) => void;
  onTeamNameChange: (value: string) => void;
  onJoinTeam: () => void;
  onLeaveTeam: () => void;
  onSaveNickname: () => void;
  onSaveColor: () => void;
  onSaveTeamName: () => void;
};

export function SettingsManager({
  identityKey,
  invitePanel,
  joinCode,
  members,
  nickname,
  colorHex,
  teamName,
  isJoiningTeam,
  isLeavingTeam,
  isSavingNickname,
  isSavingColor,
  isSavingTeamName,
  onJoinCodeChange,
  onNicknameChange,
  onColorHexChange,
  onTeamNameChange,
  onJoinTeam,
  onLeaveTeam,
  onSaveNickname,
  onSaveColor,
  onSaveTeamName,
}: Props) {
  // 開いた項目だけをマウントし、切替後も入力・保存中の状態を維持する。
  const [opened, setOpened] = useState<SettingsCategory[]>(["profile"]);
  const activeCategory = opened[0];
  const selectCategory = (category: SettingsCategory) =>
    setOpened((previous) =>
      previous[0] === category ? previous : [category, ...previous.filter((id) => id !== category)],
    );
  const nicknameError = getNicknameError(nickname);
  const colorHexError = getColorHexError(colorHex);
  const teamNameError = getTeamNameError(teamName);
  return (
    <section className="space-y-5 pb-1 md:space-y-6">
      <header>
        <h2 className="text-xl font-semibold tracking-tight text-heading">設定</h2>
      </header>
      <div className="grid min-w-0 gap-5 lg:grid-cols-[13.5rem_minmax(0,1fr)] lg:gap-8">
        <SettingsNavigation activeCategory={activeCategory} onSelect={selectCategory} />
        <div className="min-w-0">
          {SETTINGS_CATEGORIES.map(({ id, label }) => (
            <article
              key={id}
              id={`settings-${id}`}
              hidden={activeCategory !== id}
              aria-labelledby={`settings-${id}-heading`}
              className="min-w-0 rounded-2xl border border-line bg-surface p-4 sm:p-6"
            >
              <header className="mb-4 border-b border-line pb-3">
                <h2 id={`settings-${id}-heading`} className="text-base font-semibold text-heading">
                  {label}
                </h2>
              </header>
              {opened.includes(id) ? (
                <>
                  {id === "profile" ? (
                    <AccountSettingsSection
                      nickname={nickname}
                      colorHex={colorHex}
                      nicknameError={nicknameError}
                      colorHexError={colorHexError}
                      isSavingNickname={isSavingNickname}
                      isSavingColor={isSavingColor}
                      onNicknameChange={onNicknameChange}
                      onColorHexChange={onColorHexChange}
                      onSaveNickname={onSaveNickname}
                      onSaveColor={onSaveColor}
                    />
                  ) : null}
                  {id === "appearance" ? <ThemeSettings /> : null}
                  {id === "notifications" ? <PushNotificationsSection key={identityKey} /> : null}
                  {id === "team" ? (
                    <div className="space-y-6">
                      <TeamNameSection
                        teamName={teamName}
                        teamNameError={teamNameError}
                        isSavingTeamName={isSavingTeamName}
                        onTeamNameChange={onTeamNameChange}
                        onSaveTeamName={onSaveTeamName}
                      />
                      <TeamMembersSection members={members} />
                      <div className="border-t border-line pt-6">{invitePanel}</div>
                      <details className="group border-t border-line pt-4">
                        <summary className="min-h-11 cursor-pointer rounded-lg py-3 text-sm font-medium text-secondary">
                          チームの参加・切り替え
                        </summary>
                        <div className="space-y-6 pt-3">
                          <JoinTeamSection
                            joinCode={joinCode}
                            isJoiningTeam={isJoiningTeam}
                            onJoinCodeChange={onJoinCodeChange}
                            onJoinTeam={onJoinTeam}
                          />
                          <LeaveTeamSection
                            isLeavingTeam={isLeavingTeam}
                            onLeaveTeam={onLeaveTeam}
                          />
                        </div>
                      </details>
                    </div>
                  ) : null}
                  {id === "app" ? <AppUpdateSettings /> : null}
                </>
              ) : null}
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
