import { Check, Languages } from "lucide-react";

export function ProcessingSteps({ steps, active, detail }: { steps: string[]; active: number; detail?: string }) {
  const percent = detail ? parseInt(detail, 10) : null;
  return (
    <div className="g-process" role="status">
      <div className="g-orb" aria-hidden="true">
        <i /><i />
        <span>{percent === null ? <Languages className="size-7" /> : `${percent}%`}</span>
      </div>
      <ul className="g-steps">
        {steps.map((step, index) => (
          <li key={step} className={index === active ? "is-active" : index < active ? "is-done" : ""}>
            <b>{index < active && <Check className="size-3" aria-hidden="true" />}</b>
            <span>{step}</span>
          </li>
        ))}
      </ul>
      <div className={`g-bar ${percent === null ? "is-loop" : ""}`} aria-hidden="true"><div style={percent === null ? undefined : { width: `${percent}%` }} /></div>
    </div>
  );
}
