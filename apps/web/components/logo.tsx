/** The K is a queue: a doctor's door on the left, people coming towards it, and in gold whoever is next. */
export function Mark({ moving = false }: { moving?: boolean }) {
  return (
    <svg className={moving ? 'k-mark moving' : 'k-mark'} viewBox="0 0 32 32" aria-hidden="true">
      {moving && <><circle className="u0" cx="26.5" cy="5.2" r="3.2" /><circle className="l0" cx="26.5" cy="26.8" r="3.2" /></>}
      <circle className="u1" cx="26.5" cy="5.2" r="3.2" />
      <circle className="l1" cx="26.5" cy="26.8" r="3.2" />
      <circle className="u2" cx="21" cy="10.6" r="3.2" />
      <circle className="l2" cx="21" cy="21.4" r="3.2" />
      <circle className="next" cx="15.4" cy="16" r="3.6" />
      <rect x="3.5" y="2" width="5" height="28" rx="2.5" />
    </svg>
  );
}

export const Logo = () => <><Mark /><b>Kromo</b></>;

/** Shown in place of a page's content while it is fetched. It stays hidden for a moment so that quick loads don't flicker. */
export const Opening = ({ children }: { children: string }) => <div className="opening" role="status"><Mark moving /><p>{children}</p></div>;
