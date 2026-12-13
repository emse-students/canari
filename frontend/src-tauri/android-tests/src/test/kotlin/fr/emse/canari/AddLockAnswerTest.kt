package fr.emse.canari

import fr.emse.canari.push.AddLockAnswer
import org.junit.Assert.assertEquals
import org.junit.Test

/** The add-lock request classifies its outcome at the throw: a held lock is not an unresolvable host. */
class AddLockAnswerTest {

    @Test
    fun `a 201 that acquired carries the token`() {
        val a = AddLockAnswer.ofResponse(201, true, "tok")
        assertEquals(AddLockAnswer.Acquired("tok"), a)
    }

    @Test
    fun `a server that predates the token yields a null token`() {
        assertEquals(AddLockAnswer.Acquired(null), AddLockAnswer.ofResponse(201, true, "null"))
        assertEquals(AddLockAnswer.Acquired(null), AddLockAnswer.ofResponse(201, true, ""))
    }

    @Test
    fun `a 201 that did not acquire is a held lock`() {
        val a = AddLockAnswer.ofResponse(201, false, null)
        assertEquals(AddLockAnswer.Held, a)
    }

    @Test
    fun `another status is an answer`() {
        listOf(401, 403, 429, 500).forEach {
            val a = AddLockAnswer.ofResponse(it, false, null)
            assertEquals(AddLockAnswer.Answered(it), a)
        }
    }

    @Test
    fun `an unresolvable host is unreachable, never a held lock`() {
        val a = AddLockAnswer.ofThrowable(java.net.UnknownHostException("server"))
        assertEquals(AddLockAnswer.Unreachable("UnknownHostException"), a)
    }

    @Test
    fun `a body the parser refused is unreadable`() {
        assertEquals(
            AddLockAnswer.Unreadable("IllegalStateException"),
            AddLockAnswer.ofThrowable(IllegalStateException("bad")),
        )
    }

    @Test
    fun `an IOException while reading the body after a 201 is unreachable`() {
        assertEquals(
            AddLockAnswer.Unreachable("SocketTimeoutException"),
            AddLockAnswer.ofThrowable(java.net.SocketTimeoutException("read")),
        )
    }
}
