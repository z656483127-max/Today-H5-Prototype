import ChatPanel from '@/components/ChatPanel';
import RightHeader from '@/components/RightHeader';

export default function ShellLayout({ children }) {
  return (
    <div className="app">
      <ChatPanel />
      <section className="right">
        <RightHeader />
        <div className="scroll">{children}</div>
      </section>
    </div>
  );
}
