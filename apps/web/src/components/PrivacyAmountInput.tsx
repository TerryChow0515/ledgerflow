import { useEffect, useState, type InputHTMLAttributes } from 'react';

interface PrivacyAmountInputProps extends InputHTMLAttributes<HTMLInputElement> {
  hideAmounts: boolean;
}

/**
 * 隱藏金額模式下，將預填金額輸入欄改為 `type="password"`（圓點遮蔽），
 * 用戶點擊聚焦編輯時才顯示真實數字，失焦後自動恢復遮蔽。
 */
export function PrivacyAmountInput({
  hideAmounts,
  type = 'text',
  autoFocus,
  onFocus,
  onBlur,
  ...rest
}: PrivacyAmountInputProps) {
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    setEditing(false);
  }, [hideAmounts]);

  return (
    <input
      {...rest}
      type={hideAmounts && !editing ? 'password' : type}
      autoFocus={hideAmounts ? false : autoFocus}
      onFocus={(e) => {
        setEditing(true);
        onFocus?.(e);
      }}
      onBlur={(e) => {
        setEditing(false);
        onBlur?.(e);
      }}
    />
  );
}
