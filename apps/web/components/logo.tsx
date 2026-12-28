/** The K is a queue: a doctor's door on the left, people coming towards it, and in gold whoever is next. */
export function Mark() {
  return (
    <svg className="k-mark" viewBox="0 0 32 32" aria-hidden="true">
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
