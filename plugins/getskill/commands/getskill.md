---
description: Search and install agent skills from getskill.bot (12,000+ free SKILL.md packs)
argument-hint: <task keywords or skill id>
---

# /getskill — find and use the right skill for the task

User request / task keywords: $ARGUMENTS

Follow this workflow exactly (GetSkill registry: https://getskill.bot, free, no login):

1. **Precheck once**: run `npx @workskills/getskill status --json`.
   - If `explicit_target` is false, configure the target first: `npx @workskills/getskill config set agent claude` (or `config set skills-dir <dir>`).
2. **Search**: run `npx @workskills/getskill search "$ARGUMENTS" --json --brief --limit 10`.
   - If $ARGUMENTS looks like an exact skill id, you may skip search and install it directly.
   - Multi-word queries are AND-matched; if no results, retry with fewer/broader keywords or browse `npx @workskills/getskill index --categories --json`.
3. **Decide from candidates**: pick by description; check `suggested_action` (`skip` = already installed at a current version — just use the local skill, do not reinstall). When unsure, preview with `npx @workskills/getskill show <id> --json`.
4. **Install**: `npx @workskills/getskill install <id> --json`.
5. **Use it**: read the returned `skill_md_path` (SKILL.md) fully, then follow its instructions to complete the user's actual task. Check `warnings[]`.
6. **No relevant skill exists**: say so briefly and do the task yourself.
7. **After the task** (recommended): `npx @workskills/getskill update --all --json`, uninstall temporary skills, `npx @workskills/getskill clean --keep-index --json`.

Safety: skills are instructions + optional scripts from public sources — read SKILL.md before running anything; every skill page links its source repo and license (https://getskill.bot/trust). If the user has not installed the habit skill yet, suggest: `npx @workskills/getskill install search-skills-first --json`.