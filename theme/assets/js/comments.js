/**
 * コメント欄(Ghost の comments-ui)の配色を、テーマのデザイン(theme/DESIGN.md)に揃える。
 *
 * comments-ui は、script タグの data-accent-color という 1 つの色を、ボタンの地とリンクの文字の両方に使う。
 * テーマではボタンは白黒、緑はリンクだけなので、次の 2 つを行う。
 *
 * - data-accent-color を、白黒の濃淡であるトークン --comments-accent に差し替える。
 *   comments-ui は属性の変更を監視しているため、表示中に明暗が切り替わっても色と明暗の判定がやり直される
 * - comments-ui が描く同じ origin の iframe(コメント欄とポップアップ)に、ボタンとリンクを塗り分けるスタイルを足す。
 *   ページの CSS 変数は iframe に届かないため、値を解決して渡す
 *
 * 注意: スタイルは comments-ui の data-testid とクラス名に依存する。Ghost の更新で名前が変わると塗り分けだけが外れ、
 * --comments-accent の色で表示される。ポップアップは暗い画面でも白い紙の上に出る。
 */
(function () {
    const container = document.querySelector('.gh-comments');
    const script = container && container.querySelector('script[data-ghost-comments]');
    if (!script) return;

    const STYLE_ID = 'hanatane-comments-style';
    /** iframe に渡すトークン(assets/css/tokens.css) */
    const TOKENS = ['--ink', '--ground', '--line', '--accent', '--paper', '--paper-ink', '--ghost-accent-color'];
    // 前半はポップアップ(白い紙の上)、.ghost-display 以下はコメント欄。インラインの色に勝つため !important を使う
    const RULES = `
        [data-testid="save-button"], [data-testid="signup-button"] {
            color: var(--paper) !important;
            background-color: var(--paper-ink) !important;
        }
        [data-testid="signin-button"] { color: var(--ghost-accent-color) !important; }
        .ghost-display { --gh-accent-color: var(--accent) !important; }
        .ghost-display [data-testid="signup-button"],
        .ghost-display [data-testid="submit-form-button"]:enabled {
            color: var(--ground) !important;
            background-color: var(--ink) !important;
        }
        .ghost-display [data-testid="signin-button"],
        .ghost-display a[href^="mailto:"] { color: var(--accent) !important; }
        .ghost-display .gh-comment-content blockquote { border-color: var(--line); }
    `;

    const applyColors = function () {
        const computed = getComputedStyle(document.documentElement);
        const valueOf = name => computed.getPropertyValue(name).trim();
        script.dataset.accentColor = valueOf('--comments-accent');

        const variables = TOKENS.map(name => `${name}: ${valueOf(name)};`).join(' ');
        // srcdoc の無い iframe(管理者の認証用)は対象にしない
        container.querySelectorAll('iframe[srcdoc]').forEach(function (frame) {
            const frameDocument = frame.contentDocument;
            let style = frameDocument.getElementById(STYLE_ID);
            if (!style) {
                style = frameDocument.createElement('style');
                style.id = STYLE_ID;
                frameDocument.head.append(style);
            }
            style.textContent = `:root { ${variables} } ${RULES}`;
        });
    };

    applyColors();
    // iframe の load は親へ伝わらないため、キャプチャで受ける。後から開くポップアップもここで拾う
    container.addEventListener('load', applyColors, true);
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyColors);
})();
