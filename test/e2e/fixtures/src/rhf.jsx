import React from 'react';
import { createRoot } from 'react-dom/client';
import { useForm } from 'react-hook-form';
import axios from 'axios';

function SimulationForm() {
  const { register, handleSubmit, formState: { errors } } = useForm({ mode: 'onSubmit' });
  const onSubmit = (data) => axios.post('/api/v1/simulations', data, { headers: { 'X-Tenant': 'usados' } });
  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate>
      <label>Nome <input {...register('nome', { required: 'obrigatório' })} /></label>
      <label>E-mail <input {...register('email', { required: true, pattern: /^\S+@\S+\.\S+$/ })} /></label>
      <label>CPF <input {...register('cpf', { required: true, validate: (v) => v.replace(/\D/g, '').length === 11 })} /></label>
      <label>Valor de entrada <input type="number" {...register('entrada', { required: true, min: 1000 })} min="1000" /></label>
      <label>Ano <input {...register('ano', { required: true, pattern: /^\d{4}$/ })} /></label>
      <span id="errors">{Object.keys(errors).join(',')}</span>
      <button id="send" type="submit">Simular</button>
    </form>
  );
}

createRoot(document.getElementById('root')).render(<SimulationForm />);
