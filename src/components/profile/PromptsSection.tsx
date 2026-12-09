import React, { useEffect, useMemo, useRef, useState } from 'react';
import PromptEditor from '@/components/prompts/PromptEditor';
import { getPromptAnswers, type PromptAnswer } from '@/constants/prompts';

interface PromptsSectionProps {
  editedProfile: {
    fun_fact?: string | null;
    perfect_first_date?: string | null;
    last_googled?: string | null;
    favorites?: unknown;
  };
  isEditing: boolean;
  /** Called with the drafts on every change; the page turns them into the three old columns + the favorites entry. */
  onPromptsChange: (answers: PromptAnswer[]) => void;
}

/**
 * Profile tab: the prompts a person answers. In view mode it reads what is saved on the profile; in edit mode it keeps
 * its own drafts (a prompt just added has no answer yet, so it cannot live in the saved profile data) and reports
 * every change upward. Entering edit mode starts the drafts again from what is saved, so Cancel really cancels.
 */
const PromptsSection = ({ editedProfile, isEditing, onPromptsChange }: PromptsSectionProps) => {
  const saved = useMemo(
    () => getPromptAnswers(editedProfile),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editedProfile.fun_fact, editedProfile.perfect_first_date, editedProfile.last_googled, editedProfile.favorites],
  );
  const [drafts, setDrafts] = useState<PromptAnswer[]>(saved);
  const wasEditing = useRef(isEditing);

  useEffect(() => {
    if (isEditing && !wasEditing.current) setDrafts(saved);
    wasEditing.current = isEditing;
    // only the moment edit mode starts matters; while editing, the drafts are the source of truth
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditing]);

  const change = (next: PromptAnswer[]) => {
    setDrafts(next);
    onPromptsChange(next);
  };

  return <PromptEditor answers={isEditing ? drafts : saved} onChange={change} readOnly={!isEditing} />;
};

export default PromptsSection;
