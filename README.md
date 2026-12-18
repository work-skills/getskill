# GetSkill — AI 技能下载站

纯静态站点：https://getskill.bot

## 目录结构

```
├─ index.html          # 首页（技能列表 + 搜索 + 分类筛选）
├─ skill.html          # 技能详情页（?id=xxx 前端渲染）
├─ css/style.css
├─ js/app.js           # 拉取 skills.json、搜索、渲染
├─ data/skills.json    # 技能元数据（由构建脚本生成）
├─ skills/             # 技能目录：<id>/SKILL.md 源文件 + <id>.zip 下载包
├─ tools/build.ps1     # 打包 zip 并生成 skills.json
├─ tools/serve.js      # 本地预览服务器
```

## 本地预览

```bash
node tools/serve.js   # http://localhost
```
