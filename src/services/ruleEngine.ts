import { Email, Rule, RuleAction } from '@prisma/client';

type EmailCategory = string;

export interface EmailSuggestion {
  emailId: string;
  suggestedCategory: EmailCategory;
  matchedRuleId: string;
  confidence: number;
  reason: string;
}

/**
 * Check if a single rule matches an email.
 */
export function ruleMatchesEmail(rule: Rule, email: Email): boolean {
  let fieldValue = '';

  switch (rule.field) {
    case 'FROM':
      fieldValue = email.from?.toLowerCase() || '';
      break;
    case 'SUBJECT':
      fieldValue = email.subject?.toLowerCase() || '';
      break;
    case 'BODY':
      fieldValue = email.bodyPreview?.toLowerCase() || '';
      break;
  }

  const ruleValue = rule.value.toLowerCase();

  switch (rule.operator) {
    case 'CONTAINS':
      return fieldValue.includes(ruleValue);
    case 'EQUALS':
      return fieldValue === ruleValue;
    case 'STARTS_WITH':
      return fieldValue.startsWith(ruleValue);
    default:
      return false;
  }
}

/**
 * Map a RuleAction to an EmailCategory.
 */
function actionToCategory(action: RuleAction): EmailCategory {
  switch (action) {
    case 'DELETE':
      return 'DELETE';
    case 'TODO':
      return 'TODO';
    case 'SAVE_LATER':
      return 'SAVE_LATER';
    case 'SAVE_ONEDRIVE':
      return 'SAVE_ONEDRIVE';
    default:
      return 'UNCATEGORIZED';
  }
}

/** The priority a rule gives: its own category, or (old rules) the one of its action. */
export function ruleCategory(rule: Rule): EmailCategory | null {
  return rule.category || null;
}

/** "De contém \"x\"" */
export function ruleText(rule: Pick<Rule, 'field' | 'operator' | 'value'>): string {
  const f = rule.field === 'FROM' ? 'De' : rule.field === 'SUBJECT' ? 'Assunto' : 'Corpo';
  const o = rule.operator === 'CONTAINS' ? 'contém' : rule.operator === 'EQUALS' ? 'é igual a' : 'começa com';
  return `${f} ${o} "${rule.value}"`;
}

/**
 * Apply all rules to a list of emails and return suggestions.
 */
export function applySuggestions(emails: Email[], rules: Rule[]): EmailSuggestion[] {
  const suggestions: EmailSuggestion[] = [];

  for (const email of emails) {
    // Skip already categorized emails
    if (email.category !== 'UNCATEGORIZED') continue;

    // Find the first matching rule (highest confidence first)
    const sortedRules = [...rules].sort((a, b) => b.confidence - a.confidence);

    for (const rule of sortedRules) {
      // Only active rules that give a priority (suggested ones wait for approval)
      const category = ruleCategory(rule);
      if (rule.status !== 'ACTIVE' || !category) continue;
      if (rule.accountId && rule.accountId !== email.accountId) continue;
      if (ruleMatchesEmail(rule, email)) {

        let reason = '';
        switch (rule.field) {
          case 'FROM':
            reason = `Remetente ${rule.operator.toLowerCase()} "${rule.value}"`;
            break;
          case 'SUBJECT':
            reason = `Assunto ${rule.operator.toLowerCase()} "${rule.value}"`;
            break;
          case 'BODY':
            reason = `Corpo ${rule.operator.toLowerCase()} "${rule.value}"`;
            break;
        }

        suggestions.push({
          emailId: email.id,
          suggestedCategory: category,
          matchedRuleId: rule.id,
          confidence: rule.confidence,
          reason,
        });

        break; // Only one suggestion per email
      }
    }
  }

  return suggestions;
}
