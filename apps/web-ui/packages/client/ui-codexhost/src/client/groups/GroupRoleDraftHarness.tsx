import clsx from "clsx";
import { harnessIdSchema } from "@codexhost/shared-contracts";
import type {
  HarnessPermissionModeId,
  RoleAccentColor,
  RoleAvatar as RoleAvatarRef,
} from "@codexhost/shared-contracts";
import type { ModelCatalog } from "@deepseek-ai/dsh-api-remotes/client";
import type { TranslateNS } from "@deepseek-ai/dsh-client-ui-slots";
import { SelectField } from "../SelectField.tsx";
import css from "./GroupEditorModal.module.css";

export interface DraftMember {
  readonly key: string;
  readonly kind: "role" | "harness" | "existing";
  readonly hostId?: string | undefined;
  readonly hostDisplayName?: string | undefined;
  readonly hostColor?: string | undefined;
  readonly cwd?: string | undefined;
  readonly roleSlug?: string | undefined;
  readonly roleAvatar?: RoleAvatarRef | undefined;
  readonly roleAccent?: RoleAccentColor | undefined;
  readonly roleDefaultHarnessId?: string | undefined;
  readonly roleDefaultModelLabel?: string | undefined;
  readonly roleModelLabel?: string | undefined;
  readonly harnessId?: string | undefined;
  readonly harnessLabel?: string | undefined;
  readonly threadId?: string | undefined;
  readonly workspaceLabel?: string | undefined;
  readonly defaultName: string;
  readonly displayName: string;
  readonly model?: string | undefined;
  readonly thinkingOptionId?: string | undefined;
  readonly permissionModeId?: HarnessPermissionModeId | undefined;
  readonly permissionTouched?: boolean | undefined;
  readonly worktree: boolean;
}

export function changeRoleDraftHarness(
  item: DraftMember,
  harnessId: string,
  harnessLabel: string,
  permissionModeId: HarnessPermissionModeId | undefined,
): DraftMember {
  if (item.harnessId === harnessId) return item;
  return {
    ...item,
    harnessId,
    harnessLabel,
    roleModelLabel:
      harnessId === item.roleDefaultHarnessId ? item.roleDefaultModelLabel : undefined,
    model: undefined,
    thinkingOptionId: undefined,
    permissionModeId,
    permissionTouched: false,
  };
}

export function roleDraftHarnessOverride(item: DraftMember) {
  return item.harnessId && item.harnessId !== item.roleDefaultHarnessId
    ? { harnessId: harnessIdSchema.parse(item.harnessId) }
    : {};
}

export function GroupRoleDraftHarness({
  item,
  catalog,
  t,
  onChange,
}: {
  item: DraftMember;
  catalog: ModelCatalog | null | undefined;
  t: TranslateNS<"codexhostGroups">;
  onChange(harnessId: string): void;
}) {
  const current = item.harnessId ?? item.roleDefaultHarnessId ?? "codex";
  const options = (catalog?.groups ?? []).map(({ id, name }) => ({ value: id, label: name }));
  if (!options.some(({ value }) => value === current)) {
    options.unshift({ value: current, label: item.harnessLabel ?? current });
  }
  return (
    <SelectField
      size="sm"
      className={clsx(css.compactSelect, css.compactSelectModel)}
      ariaLabel={t("editor.harnessAria", { name: item.displayName.trim() || item.defaultName })}
      value={current}
      options={options}
      onChange={onChange}
    />
  );
}
