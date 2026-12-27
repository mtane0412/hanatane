/**
 * OGP設定入力フォームコンポーネント
 *
 * ユーザーが記事タイトルを入力するためのフォーム。
 */

import { useId } from "react";
import type { OgpConfig } from "@/types/ogp";

interface OgpFormProps {
	/** 現在のOGP設定 */
	config: OgpConfig;
	/** 設定変更時のコールバック */
	onChange: (config: OgpConfig) => void;
}

/**
 * OGP設定入力フォームコンポーネント
 *
 * @param props - コンポーネントのプロパティ
 */
export default function OgpForm({ config, onChange }: OgpFormProps) {
	// ユニークなIDを生成（複数のフォームが存在する場合のID衝突を防ぐ）
	const articleTitleId = useId();

	/**
	 * テキスト入力フィールドの変更ハンドラ
	 */
	const handleTextChange =
		(field: keyof OgpConfig) =>
		(e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
			onChange({ ...config, [field]: e.target.value });
		};

	return (
		<div className="space-y-4 rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
			<h2 className="text-lg font-bold text-gray-900">OGP設定</h2>

			{/* 記事タイトル */}
			<div>
				<label
					htmlFor={articleTitleId}
					className="mb-1 block text-sm font-medium text-gray-700"
				>
					記事タイトル
				</label>
				<textarea
					id={articleTitleId}
					value={config.articleTitle}
					onChange={handleTextChange("articleTitle")}
					rows={2}
					className="w-full rounded-md border border-gray-300 px-3 py-1.5 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
					placeholder="例: 記事タイトル"
				/>
			</div>
		</div>
	);
}
