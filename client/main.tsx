// Starts the board. PROVIDED - DO NOT MODIFY.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { FlightBoard } from './FlightBoard.tsx';
import './styles.css';

createRoot(document.getElementById('root')!).render(
    <StrictMode>
        <FlightBoard />
    </StrictMode>,
);
