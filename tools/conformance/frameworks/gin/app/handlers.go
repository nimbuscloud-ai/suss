package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
)

type order struct {
	Title string `json:"title" binding:"required"`
}

type orders struct{ byID map[string]string }

var errNoOrder = errors.New("no such order")

func (o *orders) find(id string) (string, error) {
	title, found := o.byID[id]
	if !found {
		return "", errNoOrder
	}
	return title, nil
}

func (o *orders) list(c *gin.Context) { c.JSON(http.StatusOK, o.byID) }

func (o *orders) show(c *gin.Context) {
	title, err := o.find(c.Param("id"))
	if errors.Is(err, errNoOrder) {
		c.JSON(http.StatusNotFound, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"title": title})
}

func (o *orders) create(c *gin.Context) {
	var in order
	if err := c.ShouldBindJSON(&in); err != nil {
		c.AbortWithStatusJSON(http.StatusUnprocessableEntity, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusCreated, in)
}

// BindJSON sends a 400 itself.
func (o *orders) replace(c *gin.Context) {
	var in order
	if err := c.BindJSON(&in); err != nil {
		return
	}
	c.JSON(http.StatusOK, in)
}

// The 400 that BindJSON sends is the status, and the 422 comes too late.
func (o *orders) rename(c *gin.Context) {
	var in order
	if c.BindJSON(&in) != nil {
		c.JSON(http.StatusUnprocessableEntity, gin.H{"error": "bad title"})
		return
	}
	c.JSON(http.StatusAccepted, in)
}

func (o *orders) remove(c *gin.Context) {
	if _, err := o.find(c.Param("id")); err != nil {
		fail(c, http.StatusNotFound, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func fail(c *gin.Context, status int, err error) {
	c.AbortWithStatusJSON(status, gin.H{"error": err.Error()})
}

type health struct{}

func (health) ServeHTTP(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) }

func standard(w http.ResponseWriter, r *http.Request) {
	http.Error(w, "gone", http.StatusGone)
}

func ok(c *gin.Context) { c.String(http.StatusOK, "ok") }

func respondsWith(status int) gin.HandlerFunc {
	return func(c *gin.Context) { c.String(status, "ok") }
}

func noReturn(c *gin.Context) {
	if c.Query("bad") != "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "bad"})
	}
	c.JSON(http.StatusOK, nil)
}

func abortNoReturn(c *gin.Context) {
	c.AbortWithStatus(http.StatusForbidden)
	c.JSON(http.StatusOK, nil)
}

func abortWithError(c *gin.Context) {
	_ = c.AbortWithError(http.StatusConflict, errors.New("taken"))
}

func statusThenJSON(c *gin.Context) {
	c.Status(http.StatusCreated)
	c.JSON(http.StatusAccepted, nil)
}

func statusThenEncode(c *gin.Context) {
	c.Status(http.StatusAccepted)
	_ = json.NewEncoder(c.Writer).Encode(order{Title: "a lamp"})
}

func writer(c *gin.Context) {
	c.Writer.WriteHeader(http.StatusCreated)
	_, _ = c.Writer.Write([]byte("made"))
}

func onlyStatus(c *gin.Context) { c.Status(http.StatusNoContent) }

func nothing(c *gin.Context) {}

func redirect(c *gin.Context) { c.Redirect(http.StatusFound, "/orders") }

func deferred(c *gin.Context) {
	defer c.String(http.StatusAccepted, "late")
	c.Header("X-Early", "1")
}

func timed() gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		c.Next()
		c.Set("took", time.Since(start))
	}
}

func needsKey(c *gin.Context) {
	if c.GetHeader("X-Key") == "" {
		c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "no key"})
		return
	}
	c.Next()
}

func needsRole(role string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.GetHeader("X-Role") != role {
			c.AbortWithStatus(http.StatusForbidden)
			return
		}
		c.Next()
	}
}
