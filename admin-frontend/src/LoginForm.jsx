/**
 * @file Asks for the admin token when the server requires it.
 */
import React, { useState } from 'react';

/**
 * @param {object} props
 * @param {string} props.message - Why the token is asked for.
 * @param {(token: string) => void} props.onSubmit - Receives the token typed, never empty.
 * @returns {JSX.Element}
 */
function LoginForm({ message, onSubmit }) {
    const [token, setToken] = useState('');

    const handleSubmit = (event) => {
        event.preventDefault();
        if (token.trim()) onSubmit(token.trim());
    };

    return (
        <div className="AdminApp">
            <h1>Dashboard Amministratore</h1>
            <form className="controls-section admin-login" onSubmit={handleSubmit}>
                <h2>Accesso</h2>
                <p>{message}</p>
                <label htmlFor="admin-token">Token admin:</label>
                <input
                    id="admin-token"
                    type="password"
                    autoComplete="current-password"
                    autoFocus
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                />
                <button type="submit">Entra</button>
            </form>
        </div>
    );
}

export default LoginForm;
