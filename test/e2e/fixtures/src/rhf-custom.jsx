import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useForm, Controller } from 'react-hook-form';
import axios from 'axios';

// A div-based dropdown, like react-select or MUI: no native <select> to fill.
function Dropdown({ value, onChange, options }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="dropdown">
      <div role="combobox" aria-expanded={open} tabIndex={0} onClick={() => setOpen(!open)}>
        {value ? options.find((o) => o.value === value).label : 'Escolha o vendedor'}
      </div>
      {open && (
        <ul role="listbox">
          {options.map((o) => <li key={o.value} role="option" onClick={() => { onChange(o.value); setOpen(false); }}>{o.label}</li>)}
        </ul>
      )}
    </div>
  );
}

function AssignForm() {
  const { control, register, handleSubmit, formState: { errors } } = useForm();
  const onSubmit = (data) => axios.post(`/api/v1/leads/${data.leadId}/assign`, { sellerId: data.sellerId });
  return (
    <form onSubmit={handleSubmit(onSubmit)}>
      <label>Lead <input {...register('leadId', { required: true })} /></label>
      <Controller
        name="sellerId"
        control={control}
        rules={{ required: true }}
        render={({ field }) => <Dropdown value={field.value} onChange={field.onChange} options={[{ value: '7', label: 'Maria' }, { value: '9', label: 'João' }]} />}
      />
      <span id="errors">{Object.keys(errors).join(',')}</span>
      <button id="send" type="submit">Atribuir</button>
    </form>
  );
}

createRoot(document.getElementById('root')).render(<AssignForm />);
