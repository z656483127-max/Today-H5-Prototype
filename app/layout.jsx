import './globals.css';
export const metadata = {
  title: 'Today · H5 原型',
  description: '会记得你、主动帮你的个人 AI 助理（原型）',
};

export default function RootLayout({ children }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
