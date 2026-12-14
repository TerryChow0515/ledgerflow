# 智帳通 LedgerFlow — iPhone「捷徑」零伺服器自動記帳指南

> **v3.7 零伺服器架構**：毋須任何雲端 Webhook 伺服器或密鑰！直接透過本機專屬安全權杖（`token`）的 URL Deep Link，拍卡一秒寫入本機帳本並自動同步 Google Drive。

## 1. 取得你的專屬捷徑網址

打開 智帳通 App → **設定** → **自動記帳（Apple Pay 捷徑）**，一鍵複製含本機專屬 `token` 的範本網址：

```text
https://terrychow0515.github.io/ledgerflow/?auto=1&token=<你的本機權杖>&merchant=商戶名稱&amount=交易金額&card=卡片名稱
```

- 若外部連結缺少或權杖不符，智帳通不會自動寫入，只會開啟記帳確認視窗保障帳本安全。
- 亦支援指定分類（`&category=飲食`）或直接觸發已存範本（`&preset=<範本ID或標題>`）。

## 2. iPhone 30 秒設定步驟

1. 打開 iPhone 內建 **「捷徑（Shortcuts）」** App → 底部點 **「自動化」** → 右上角 **「+」**。
2. 選擇 **「交易（Transaction）」** → 勾選你的 Apple Pay 信用卡／八達通 → 選擇 **「立即執行」**。
3. 新增動作 **「URL 編碼」** 分別編碼「商戶」與「卡片或通行證」。
4. 新增動作 **「打開 URL」**，貼上上方網址，並把 `商戶名稱`、`交易金額`、`卡片名稱` 換成對應捷徑變數即可！

## 3. 鎖屏／主畫面快速記帳連結

於 **設定 → 自動記帳 → 鎖屏／主畫面快速記帳連結** 內亦可一鍵複製：
- 直開記帳鍵盤：`/?action=quick-entry`
- 直開粵語語音記帳：`/?action=voice-entry`
- 直開 AI 財務助手：`/?action=ai-assistant`
- 常用預設一鍵自動入帳（如早餐、港鐵、咖啡等自訂範本）
