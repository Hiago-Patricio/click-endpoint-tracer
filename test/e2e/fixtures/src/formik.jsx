import React from 'react';
import { createRoot } from 'react-dom/client';
import { Formik, Form, Field } from 'formik';

function validate(values) {
  const errors = {};
  if (!values.placa || !/^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(values.placa)) errors.placa = 'placa';
  if (!values.km || Number(values.km) <= 0) errors.km = 'km';
  if (!values.cor) errors.cor = 'cor';
  return errors;
}

function VehicleForm() {
  return (
    <Formik
      initialValues={{ placa: '', km: '', cor: '' }}
      validate={validate}
      onSubmit={(values) => fetch('/api/vehicles/123', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values) })}
    >
      {({ errors }) => (
        <Form>
          <label>Placa <Field name="placa" /></label>
          <label>Km <Field name="km" type="number" /></label>
          <label>Cor <Field as="select" name="cor"><option value="">Selecione</option><option value="preto">Preto</option></Field></label>
          <span id="errors">{Object.keys(errors).join(',')}</span>
          <button id="send" type="submit">Salvar veículo</button>
        </Form>
      )}
    </Formik>
  );
}

createRoot(document.getElementById('root')).render(<VehicleForm />);
