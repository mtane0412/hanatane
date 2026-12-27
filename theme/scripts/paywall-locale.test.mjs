/**
 * 限定記事・限定ページを読めない人に出る案内(Ghost 標準の content-cta)の日本語訳のテスト。
 *
 * 案内の文言は Ghost 本体のテンプレートにあり、テーマの locales/ja.json に訳が無いと英語のまま表示される。
 * あわせて、ヘッダーと登録フォームのボタンが案内のボタンと同じ言葉であること、フォーム送信後の表示に訳があることも確かめる。
 * Ghost が読むのはビルド後の locales/ja.json なので、そちらを検証する。
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const translations = JSON.parse(readFileSync(new URL('../locales/ja.json', import.meta.url), 'utf8'));

// Ghost 6.63.0 の core/frontend/helpers/tpl/content-cta.hbs で使われるキー(プランを限定した公開範囲は使っていないため除く)
const paywallKeys = [
    'This page is for paying subscribers only',
    'This post is for paying subscribers only',
    'This page is for subscribers only',
    'This post is for subscribers only',
    'Upgrade your account',
    'Subscribe now',
    'Already have an account?',
    'Sign in'
];

for (const key of paywallKeys) {
    test(`限定コンテンツの案内「${key}」に日本語訳がある`, () => {
        assert.match(translations[key] ?? '', /[ぁ-んァ-ヶ一-龠]/);
    });
}

test('登録を始めるボタンの言葉が、ヘッダー・登録フォームと限定コンテンツの案内で揃っている', () => {
    assert.equal(translations.Subscribe, translations['Subscribe now']);
});

test('登録フォームの送信後の表示に日本語訳がある', () => {
    assert.match(translations['Email sent'] ?? '', /[ぁ-んァ-ヶ一-龠]/);
});
