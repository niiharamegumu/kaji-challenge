import { useAtom, useSetAtom } from "jotai";
import { Plus } from "lucide-react";
import { useState } from "react";

import type {
  CreatePenaltyRuleRequest,
  UpdatePenaltyRuleRequest,
} from "../../../lib/api/operations";
import { FooterQuickAction } from "../../../shared/components/FooterQuickAction";
import { statusMessageAtom } from "../../../shared/state/status";
import { PenaltyRuleCreateForm, PenaltyRuleManager } from "../components/PenaltyRuleManager";
import { usePenaltyRuleMutations, usePenaltyRulesQuery } from "../hooks/usePenaltyRules";
import { initialRuleFormState, ruleFormAtom } from "../state/forms";

export function PenaltiesPage() {
  const rulesQuery = usePenaltyRulesQuery();
  const [isCreateOpen, setIsCreateOpen] = useState(false);

  const [ruleForm, setRuleForm] = useAtom(ruleFormAtom);
  const setStatus = useSetAtom(statusMessageAtom);
  const { createRule, removeRule, updateRule } = usePenaltyRuleMutations(setStatus);

  const handleCreateRule = async () => {
    const payload: CreatePenaltyRuleRequest = {
      name: ruleForm.name,
      threshold: Number(ruleForm.threshold),
    };
    await createRule.mutateAsync(payload);
    setRuleForm(initialRuleFormState);
    setIsCreateOpen(false);
  };

  const handleUpdateRule = async (ruleId: string, payload: UpdatePenaltyRuleRequest) => {
    await updateRule.mutateAsync({ ruleId, payload });
  };

  return (
    <section className="mt-2 w-full pb-1 md:mt-4">
      <PenaltyRuleManager
        rules={rulesQuery.data}
        isUpdating={updateRule.isPending}
        onDelete={(ruleId) => {
          removeRule.mutate(ruleId);
        }}
        onUpdate={handleUpdateRule}
      />
      <FooterQuickAction
        isOpen={isCreateOpen}
        isSubmitting={createRule.isPending}
        submitFailed={createRule.isError}
        title="ペナルティルールを追加"
        submitIcon={<Plus size={16} aria-hidden="true" />}
        submitDisabled={ruleForm.name.trim().length === 0 || Number(ruleForm.threshold) < 1}
        onOpen={() => {
          createRule.reset();
          setIsCreateOpen(true);
        }}
        onClose={() => setIsCreateOpen(false)}
        onSubmit={handleCreateRule}
      >
        <PenaltyRuleCreateForm form={ruleForm} onFormChange={setRuleForm} />
      </FooterQuickAction>
    </section>
  );
}
