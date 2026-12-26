/**
 * OGP設定入力フォームコンポーネント
 *
 * ユーザーが記事タイトルと著者アイコンを入力するためのフォーム。
 */

import { Upload } from "lucide-react";
import { useId, useRef } from "react";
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
	const authorIconId = useId();

	// ファイル入力のref（プログラムから開くため）
	const fileInputRef = useRef<HTMLInputElement>(null);

	/**
	 * テキスト入力フィールドの変更ハンドラ
	 */
	const handleTextChange =
		(field: keyof OgpConfig) =>
		(e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
			onChange({ ...config, [field]: e.target.value });
		};

	/**
	 * ファイル選択ボタンのクリックハンドラ
	 */
	const handleFileButtonClick = () => {
		fileInputRef.current?.click();
	};

	/**
	 * 著者アイコンファイルの選択ハンドラ
	 */
	const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		const file = e.target.files?.[0];
		if (!file) return;

		// ファイルをDataURLとして読み込む
		const reader = new FileReader();
		reader.onload = (event) => {
			const dataUrl = event.target?.result as string;
			onChange({ ...config, authorIconUrl: dataUrl });
		};
		reader.readAsDataURL(file);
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

			{/* 著者アイコン */}
			<div>
				<label
					htmlFor={authorIconId}
					className="mb-1 block text-sm font-medium text-gray-700"
				>
					著者アイコン
				</label>
				<div className="flex items-center gap-3">
					{/* アイコンプレビュー */}
					<img
						src={config.authorIconUrl || "/default_icon512.png"}
						alt="著者アイコン"
						className="size-12 rounded-full border-2 border-gray-200 object-cover"
					/>

					{/* ファイル選択ボタン */}
					<button
						type="button"
						onClick={handleFileButtonClick}
						className="flex items-center gap-2 rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
					>
						<Upload className="size-4" />
						ファイルを選択
					</button>

					{/* 非表示のファイル入力 */}
					<input
						id={authorIconId}
						ref={fileInputRef}
						type="file"
						accept="image/*"
						onChange={handleFileChange}
						className="hidden"
					/>
				</div>
			</div>

		</div>
	);
}
