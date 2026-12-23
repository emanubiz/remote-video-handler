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
        <form className="login" onSubmit={handleSubmit}>
            <h1>Regia</h1>
            <p id="login-message" role="alert">{message}</p>
            <label htmlFor="admin-token">Token admin</label>
            <div className="login-row">
                <input
                    id="admin-token"
                    className="text-field"
                    type="password"
                    aria-describedby="login-message"
                    autoComplete="current-password"
                    autoFocus
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                />
                <button className="primary" type="submit">Entra</button>
            </div>
        </form>
    );
}

export default LoginForm;
