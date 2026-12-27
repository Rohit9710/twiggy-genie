export const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;

/** The green/brown mark printed on every packaged food in India. */
export function Mark({ type }: { type: 'veg' | 'egg' | 'nonveg' }) {
  const label = type === 'veg' ? 'Vegetarian' : type === 'egg' ? 'Contains egg' : 'Non-vegetarian';
  return <span className={`mark ${type}`} role="img" aria-label={label} title={label} />;
}

export const Heat = ({ level }: { level: number }) => (
  <span className="heat" role="img" aria-label={`Spice ${level} of 5`} title={`Spice ${level} of 5`}>
    {[1, 2, 3, 4, 5].map((i) => <i key={i} className={i <= level ? 'on' : ''} />)}
  </span>
);

const STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
export function Tracker({ status }: { status: string }) {
  if (status === 'CANCELLED') return <p className="cancelled">Cancelled</p>;
  const at = STEPS.indexOf(status);
  return (
    <ol className="tracker">
      {STEPS.map((s, i) => <li key={s} className={i < at ? 'done' : i === at ? 'now' : ''} aria-current={i === at ? 'step' : undefined}>{s.replace(/_/g, ' ').toLowerCase()}</li>)}
    </ol>
  );
}
