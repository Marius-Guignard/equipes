package fr.marius.equipes

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

// Relance la connexion après le redémarrage du téléphone ou une mise à jour de l'appli.
class DemarrageReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        if (c.getSharedPreferences("eq", Context.MODE_PRIVATE).getString("token", null) != null)
            try { ConnexionService.demarrer(c) } catch (e: Exception) { }
    }
}
