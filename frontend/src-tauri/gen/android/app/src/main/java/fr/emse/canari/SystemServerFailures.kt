package fr.emse.canari

import android.os.RemoteException

/**
 * WHETHER A THROW IS THE SYSTEM SERVER'S FAILURE, not a defect of the code that met it: the platform
 * rethrows a binder `RemoteException` through `rethrowFromSystemServer` as a RuntimeException caused
 * by it (a `DeadSystemException`, itself a RemoteException, when the system died). The one reading
 * [CanariFirebaseMessagingService.holdsDirectReply] and `shadeBannerOf` already make, shared so a
 * post that fails the same way is classified the same way ([push.HeldFrames.afterThrow]).
 */
object SystemServerFailures {
    fun isOne(e: Throwable): Boolean = e is RemoteException || e.cause is RemoteException
}
