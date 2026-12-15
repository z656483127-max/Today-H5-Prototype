export default function MenuButton({ openMenu }) {
  return <button type="button" className="tm-menu-trigger" onClick={openMenu}
    aria-label="打开菜单" aria-haspopup="dialog">
    <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 8.5h16M4 15.5h16"/></svg>
  </button>;
}
