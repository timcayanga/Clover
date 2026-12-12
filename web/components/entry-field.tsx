import { cloneElement, useId, type ReactElement, type ReactNode } from "react";

type EntryFieldProps = {
  label: string;
  className?: string;
  labelClassName?: string;
} & (
  | { picker: true; children: ReactNode }
  | { picker?: false; children: ReactElement<{ id?: string }> }
);

export function EntryField(props: EntryFieldProps) {
  const id = useId();
  const { label, className = "entry-field", labelClassName = "entry-field__label" } = props;

  return (
    <div className={className}>
      {props.picker ? (
        <>
          <span className={labelClassName}>{label}</span>
          {props.children}
        </>
      ) : (
        <>
          <label className={labelClassName} htmlFor={id}>{label}</label>
          {cloneElement(props.children, { id })}
        </>
      )}
    </div>
  );
}
