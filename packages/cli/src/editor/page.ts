// ローカル GUI エディタの HTML シェル（外部リソース読み込みゼロ、CSP で自サーバー限定）。

export const EDITOR_HTML = `<!doctype html>
<html lang="ja" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>segraph editor</title>
<link rel="stylesheet" href="/editor.css">
</head>
<body>
<div id="root"></div>
<script src="/editor.js"></script>
</body>
</html>
`;
